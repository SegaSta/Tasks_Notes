let tasks = new Array();
let customCategories = ['Default', 'Личное', 'Покупки', 'Работа'];
let activeView = 'all';
let durationMode = 'duration';
let sortMode = 'deadline';
let ntfyTopic = '';
let searchQuery = '';
let dirHandle = null;
let savedDirHandle = null;
let swRegistration = null;
let pendingImportTasks = new Array();

let activeCalTargetInputId = null;
let calCurrentYear = new Date().getFullYear();
let calCurrentMonth = new Date().getMonth();

let initialFormSnapshot = '';

document.addEventListener('DOMContentLoaded', async () => {
  bindEvents();
  loadState();
  renderAll();
  await initServiceWorker();
  requestNotificationPermission();
  await initFolderGate();
  checkUrlTaskParam();
  startTicker();
});

async function initServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      swRegistration = await navigator.serviceWorker.register('./sw.js?v=14');
      await swRegistration.update();

      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'OPEN_TASK' && event.data.taskId) {
          openTaskScreen(event.data.taskId);
        }
      });
    } catch (e) {
      console.warn('SW registration failed:', e);
    }
  }
}

function checkUrlTaskParam() {
  const params = new URLSearchParams(window.location.search);
  const taskId = params.get('openTask');
  if (taskId) {
    openTaskScreen(taskId);
    window.history.replaceState({}, document.title, window.location.pathname);
  }
}

function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

async function initFolderGate() {
  const overlay = document.getElementById('setup-overlay');
  const btnPick = document.getElementById('btn-setup-pick');
  const btnFallback = document.getElementById('btn-setup-fallback');
  const desc = document.getElementById('setup-desc');

  if (!('showDirectoryPicker' in window)) {
    const skipped = localStorage.getItem('md_fs_skipped') === 'true';
    if (!skipped) {
      desc.textContent = 'Ваш браузер не поддерживает прямой доступ к папкам (нужен Chrome на Android 11+). Можно продолжить с сохранением в память приложения.';
      btnPick.classList.add('hidden');
      btnFallback.classList.remove('hidden');
      overlay.classList.remove('hidden');
    }
    return;
  }

  savedDirHandle = await getStoredDirectoryHandle();
  if (savedDirHandle) {
    try {
      const perm = await savedDirHandle.queryPermission({ mode: 'readwrite' });
      if (perm === 'granted') {
        dirHandle = savedDirHandle;
        updateFolderUI(dirHandle.name);
        await syncFromFolder();
      } else {
        document.getElementById('sync-folder-name').textContent = savedDirHandle.name;
        document.getElementById('drawer-folder-badge').textContent = `Папка .md: ${savedDirHandle.name} (ожидает)`;
        document.getElementById('settings-folder-status').textContent = `Папка «${savedDirHandle.name}» готова к синхронизации`;
        document.getElementById('sync-banner').classList.remove('hidden');
      }
    } catch (e) {
      console.warn('Handle check error:', e);
    }
    return;
  }

  overlay.classList.remove('hidden');
}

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

function reconnectSavedFolderSync() {
  if (!savedDirHandle) return;
  savedDirHandle.requestPermission({ mode: 'readwrite' }).then(async (perm) => {
    if (perm === 'granted') {
      dirHandle = savedDirHandle;
      document.getElementById('sync-banner').classList.add('hidden');
      updateFolderUI(dirHandle.name);
      await syncFromFolder();
    }
  }).catch((e) => console.warn('Reconnect failed:', e));
}

function updateFolderUI(folderName) {
  document.getElementById('drawer-folder-badge').textContent = `Папка .md: ${folderName}`;
  document.getElementById('settings-folder-status').textContent = `Статус: подключена папка «${folderName}»`;
}

function loadState() {
  try {
    const savedTasks = localStorage.getItem('md_tasks_v2');
    const savedCats = localStorage.getItem('md_cats_v2');
    const savedSort = localStorage.getItem('md_sort_mode');
    const savedTopic = localStorage.getItem('md_ntfy_topic');
    if (savedTasks) tasks = JSON.parse(savedTasks);
    if (savedCats) customCategories = JSON.parse(savedCats);
    if (savedSort) sortMode = savedSort;
    if (savedTopic) ntfyTopic = savedTopic;
  } catch (e) {
    tasks = new Array();
  }
  if (!customCategories.includes('Default')) customCategories.unshift('Default');
  const sortSelect = document.getElementById('setting-sort-mode');
  if (sortSelect) sortSelect.value = sortMode;
  const topicInput = document.getElementById('setting-ntfy-topic');
  if (topicInput) topicInput.value = ntfyTopic;
}

function saveState() {
  localStorage.setItem('md_tasks_v2', JSON.stringify(tasks));
  localStorage.setItem('md_cats_v2', JSON.stringify(customCategories));
  localStorage.setItem('md_sort_mode', sortMode);
  localStorage.setItem('md_ntfy_topic', ntfyTopic);
}

function selectFolderSync() {
  if (!('showDirectoryPicker' in window)) {
    alert('Прямой доступ к папкам поддерживается в Google Chrome на Android 11+.');
    return;
  }
  window.showDirectoryPicker({ mode: 'readwrite' }).then(async (handle) => {
    dirHandle = handle;
    savedDirHandle = handle;
    await storeDirectoryHandle(dirHandle);
    document.getElementById('setup-overlay').classList.add('hidden');
    document.getElementById('sync-banner').classList.add('hidden');
    updateFolderUI(dirHandle.name);
    await syncFromFolder();
    for (const t of tasks) {
      await writeTaskFile(t);
    }
  }).catch((e) => console.warn('Выбор папки отменен', e));
}

async function syncFromFolder() {
  if (!dirHandle) return;
  const loaded = new Array();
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

function getTaskDeadlineDate(task) {
  if (task.endAt) {
    return task.endAt.includes('T') ? new Date(task.endAt) : new Date(`${task.endAt}T23:59:59`);
  }
  if (task.allDayDate) {
    return new Date(`${task.allDayDate}T23:59:59`);
  }
  return null;
}

function isTaskOverdue(task, now = new Date()) {
  if (task.completed) return false;
  const deadline = getTaskDeadlineDate(task);
  return deadline ? now > deadline : false;
}

function isTaskInProgress(task, now = new Date()) {
  if (task.completed) return false;
  if (isTaskOverdue(task, now)) return false;
  if (!task.notifyAt) return false;
  return now >= new Date(task.notifyAt);
}

function computeCurrentDeadlineToken(endAt, allDayDate) {
  if (endAt) return endAt;
  if (allDayDate) return allDayDate;
  return null;
}

function getStartOfDay(dateObj) {
  return new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
}

function getRelativeDayName(targetDate, now = new Date()) {
  const startTarget = getStartOfDay(targetDate);
  const startToday = getStartOfDay(now);
  const diffDays = Math.round((startTarget - startToday) / 86400000);

  if (diffDays === 0) return 'Сегодня';
  if (diffDays === 1) return 'Завтра';
  if (diffDays === -1) return 'Вчера';
  return null;
}

function formatHumanDateTime(dateObj, includeTime = true) {
  if (!dateObj || isNaN(dateObj.getTime())) return '';
  const rel = getRelativeDayName(dateObj);
  const timePart = dateObj.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

  if (rel) {
    return includeTime ? `${rel}, ${timePart}` : rel;
  }

  const weekdays = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const months = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const wd = weekdays.at(dateObj.getDay());
  const day = dateObj.getDate();
  const mon = months.at(dateObj.getMonth());

  return includeTime ? `${wd}, ${day} ${mon}, ${timePart}` : `${wd}, ${day} ${mon}`;
}

function formatTokenDisplay(token) {
  if (!token) return '';
  if (token.includes('T')) {
    return formatHumanDateTime(new Date(token), true);
  }
  const d = new Date(`${token}T00:00:00`);
  return `${formatHumanDateTime(d, false)} (весь день)`;
}

function getTaskSectionInfo(task, now = new Date()) {
  if (isTaskOverdue(task, now)) {
    return { key: 'overdue', title: 'Просрочено', order: 0, cls: 'overdue-group' };
  }
  if (isTaskInProgress(task, now)) {
    return { key: 'in_progress', title: 'В работе', order: 1, cls: 'inprogress-group' };
  }

  let refDate = null;
  if (sortMode === 'notify' && task.notifyAt) {
    refDate = new Date(task.notifyAt);
  } else {
    refDate = getTaskDeadlineDate(task) || (task.notifyAt ? new Date(task.notifyAt) : null);
  }

  if (!refDate) {
    return { key: 'nodate', title: 'Без срока', order: 7, cls: '' };
  }

  const startToday = getStartOfDay(now);
  const startTarget = getStartOfDay(refDate);
  const diffDays = Math.round((startTarget - startToday) / 86400000);

  if (diffDays <= 0) {
    return { key: 'today', title: 'Сегодня', order: 2, cls: '' };
  }
  if (diffDays === 1) {
    return { key: 'tomorrow', title: 'Завтра', order: 3, cls: '' };
  }

  const dayOfWeek = now.getDay() === 0 ? 7 : now.getDay();
  const daysToSunday = 7 - dayOfWeek;
  const endOfThisWeek = new Date(startToday);
  endOfThisWeek.setDate(startToday.getDate() + daysToSunday);

  const endOfNextWeek = new Date(endOfThisWeek);
  endOfNextWeek.setDate(endOfThisWeek.getDate() + 7);

  if (startTarget <= endOfThisWeek) {
    return { key: 'this_week', title: 'На этой неделе', order: 4, cls: '' };
  }
  if (startTarget <= endOfNextWeek) {
    return { key: 'next_week', title: 'На следующей неделе', order: 5, cls: '' };
  }

  return { key: 'later', title: 'Позже', order: 6, cls: '' };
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
  scheduleTriggerNotifications(task);
  scheduleRemotePush(task);
}

function serializeTaskToMarkdown(task) {
  const overdueNow = isTaskOverdue(task);
  const inProgNow = isTaskInProgress(task);
  return `---
id: ${task.id}
category: "${task.category.replace(/"/g, '\\"')}"
allDayDate: ${task.allDayDate ? `"${task.allDayDate}"` : 'null'}
notifyAt: ${task.notifyAt ? `"${task.notifyAt}"` : 'null'}
endAt: ${task.endAt ? `"${task.endAt}"` : 'null'}
firstDeadline: ${task.firstDeadline ? `"${task.firstDeadline}"` : 'null'}
inProgress: ${inProgNow}
overdue: ${overdueNow}
collapsed: ${Boolean(task.collapsed)}
completed: ${task.completed}
completedAt: ${task.completedAt ? `"${task.completedAt}"` : 'null'}
notified: ${task.notified}
overdueNotified: ${Boolean(task.overdueNotified)}
---

${task.text}
`;
}

function parseSingleMarkdown(mdText, fileName = '') {
  const match = mdText.match(/^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/);
  if (!match) return null;
  const rawMeta = match.at(1) || '';
  const rawBody = match.at(2) || '';
  const meta = {};
  rawMeta.split('\n').forEach(line => {
    const idx = line.indexOf(':');
    if (idx > -1) {
      const k = line.slice(0, idx).trim();
      let v = line.slice(idx + 1).trim();
      if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      meta[k] = v;
    }
  });
  const parsedEndAt = meta.endAt === 'null' || !meta.endAt ? null : meta.endAt;
  const parsedAllDay = meta.allDayDate === 'null' || !meta.allDayDate ? null : meta.allDayDate;
  const parsedFirst = meta.firstDeadline === 'null' || !meta.firstDeadline
    ? computeCurrentDeadlineToken(parsedEndAt, parsedAllDay)
    : meta.firstDeadline;

  return {
    id: meta.id || fileName.replace('task_', '').replace('.md', '') || Date.now().toString(),
    category: meta.category || 'Default',
    allDayDate: parsedAllDay,
    notifyAt: meta.notifyAt === 'null' || !meta.notifyAt ? null : meta.notifyAt,
    endAt: parsedEndAt,
    firstDeadline: parsedFirst,
    collapsed: meta.collapsed === 'true',
    completed: meta.completed === 'true',
    completedAt: meta.completedAt === 'null' || !meta.completedAt ? null : meta.completedAt,
    notified: meta.notified === 'true',
    overdueNotified: meta.overdueNotified === 'true',
    text: rawBody.trim()
  };
}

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
  const file = e.target.files.item(0);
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
  closeAllOverlays();
  renderAll();
  alert('Задачи успешно импортированы!');
}

function startTicker() {
  setInterval(() => {
    const now = new Date();
    let needRender = false;

    tasks.forEach(task => {
      if (task.completed) return;

      if (task.notifyAt && !task.notified && now >= new Date(task.notifyAt)) {
        task.notified = true;
        sendNotification(task, false);
        saveTask(task);
        needRender = true;
      }

      const isOverdueNow = isTaskOverdue(task, now);
      if (isOverdueNow && !task.overdueNotified) {
        task.overdueNotified = true;
        sendNotification(task, true);
        saveTask(task);
        needRender = true;
      }

      const isInProgNow = isTaskInProgress(task, now);
      if (task._wasOverdue !== isOverdueNow || task._wasInProg !== isInProgNow) {
        task._wasOverdue = isOverdueNow;
        task._wasInProg = isInProgNow;
        needRender = true;
      }
    });

    if (needRender) renderTasksList();
  }, 1000);
}

function buildNotificationPayload(task, isOverdue = false) {
  const lines = task.text.split('\n').map(l => l.trim()).filter(Boolean);
  const title = lines.at(0) || 'Задача';
  const restText = lines.slice(1).join(' ');

  let body = '';
  if (isOverdue) {
    body = restText ? `Срок истек! ${restText}` : 'Срок выполнения задачи истек!';
  } else {
    body = restText || task.text;
  }

  return { title, body };
}

async function scheduleRemotePush(task) {
  const cleanTopic = ntfyTopic.trim();
  if (!cleanTopic || task.completed) return;

  const appClickUrl = `${window.location.origin}${window.location.pathname}?openTask=${encodeURIComponent(task.id)}`;

  if (task.notifyAt && !task.notified) {
    const ts = Math.floor(new Date(task.notifyAt).getTime() / 1000);
    if (ts > Math.floor(Date.now() / 1000) + 10) {
      const { title, body } = buildNotificationPayload(task, false);
      fetch(`https://ntfy.sh{encodeURIComponent(cleanTopic)}`, {
        method: 'POST',
        body: body,
        headers: {
          'Title': encodeURIComponent(title),
          'At': String(ts),
          'Click': appClickUrl,
          'Tags': 'alarm_clock'
        }
      }).catch(() => {});
    }
  }

  const deadline = getTaskDeadlineDate(task);
  if (deadline && !task.overdueNotified) {
    const tsEnd = Math.floor(deadline.getTime() / 1000);
    if (tsEnd > Math.floor(Date.now() / 1000) + 10) {
      const { title, body } = buildNotificationPayload(task, true);
      fetch(`https://ntfy.sh{encodeURIComponent(cleanTopic)}`, {
        method: 'POST',
        body: body,
        headers: {
          'Title': encodeURIComponent(title),
          'At': String(tsEnd),
          'Click': appClickUrl,
          'Priority': 'high',
          'Tags': 'warning'
        }
      }).catch(() => {});
    }
  }
}

async function scheduleTriggerNotifications(task) {
  if (!swRegistration || task.completed) return;
  if (!('showTrigger' in Notification.prototype && typeof TimestampTrigger !== 'undefined')) return;

  if (task.notifyAt && !task.notified) {
    const tStart = new Date(task.notifyAt).getTime();
    if (tStart > Date.now()) {
      const { title, body } = buildNotificationPayload(task, false);
      try {
        await swRegistration.showNotification(title, {
          body,
          tag: `task-start-${task.id}`,
          data: { taskId: task.id },
          showTrigger: new TimestampTrigger(tStart)
        });
      } catch (e) {}
    }
  }

  const deadline = getTaskDeadlineDate(task);
  if (deadline && !task.overdueNotified) {
    const tEnd = deadline.getTime();
    if (tEnd > Date.now()) {
      const { title, body } = buildNotificationPayload(task, true);
      try {
        await swRegistration.showNotification(title, {
          body,
          tag: `task-overdue-${task.id}`,
          data: { taskId: task.id },
          showTrigger: new TimestampTrigger(tEnd)
        });
      } catch (e) {}
    }
  }
}

function sendNotification(task, isOverdue = false) {
  if (Notification.permission !== 'granted') return;
  const { title, body } = buildNotificationPayload(task, isOverdue);
  const opts = {
    body,
    tag: isOverdue ? `task-overdue-${task.id}` : `task-start-${task.id}`,
    data: { taskId: task.id }
  };
  if (swRegistration) {
    swRegistration.showNotification(title, opts);
  } else {
    const n = new Notification(title, opts);
    n.onclick = () => {
      window.focus();
      openTaskScreen(task.id);
    };
  }
}

function openCustomCalendar(targetInputId) {
  activeCalTargetInputId = targetInputId;
  const currentVal = document.getElementById(targetInputId).value;
  const baseDate = currentVal ? new Date(`${currentVal}T00:00:00`) : new Date();
  calCurrentYear = baseDate.getFullYear();
  calCurrentMonth = baseDate.getMonth();

  renderCalendarGrid();
  pushScreenState('calendar');
  document.getElementById('calendar-modal').classList.remove('hidden');
}

function closeCustomCalendar(useHistoryBack = true) {
  const modal = document.getElementById('calendar-modal');
  if (modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  if (useHistoryBack && history.state && history.state.screen === 'calendar') {
    history.back();
  }
}

function openAssociatedTimePicker(dateInputId) {
  const timeInputId = dateInputId === 'task-date' ? 'task-time' : 'task-end-time';
  const timeEl = document.getElementById(timeInputId);
  if (!timeEl) return;

  setTimeout(() => {
    try {
      if (typeof timeEl.showPicker === 'function') {
        timeEl.showPicker();
      } else {
        timeEl.focus();
        timeEl.click();
      }
    } catch (_) {
      timeEl.focus();
    }
  }, 80);
}

function setCalendarValue(yyyyMmDd, autoOpenTime = false) {
  if (!activeCalTargetInputId) return;
  const savedTargetId = activeCalTargetInputId;
  document.getElementById(savedTargetId).value = yyyyMmDd;
  updatePickerButtonLabels();
  closeCustomCalendar(true);

  if (yyyyMmDd && autoOpenTime) {
    openAssociatedTimePicker(savedTargetId);
  }
}

function renderCalendarGrid() {
  const monthNames = [
    'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
    'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
  ];
  document.getElementById('cal-month-title').textContent = `${monthNames.at(calCurrentMonth)} ${calCurrentYear}`;

  const grid = document.getElementById('cal-days-grid');
  const firstDayOfMonth = new Date(calCurrentYear, calCurrentMonth, 1);
  const startOffset = (firstDayOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(calCurrentYear, calCurrentMonth + 1, 0).getDate();

  const todayStr = getLocalTodayStr();
  const selectedVal = activeCalTargetInputId ? document.getElementById(activeCalTargetInputId).value : '';

  let html = '';
  for (let i = 0; i < startOffset; i++) {
    html += '<div class="cal-day empty"></div>';
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const mm = String(calCurrentMonth + 1).padStart(2, '0');
    const dd = String(d).padStart(2, '0');
    const fullStr = `${calCurrentYear}-${mm}-${dd}`;
    const isToday = fullStr === todayStr;
    const isSelected = fullStr === selectedVal;

    html += `<button type="button" class="cal-day ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}" onclick="setCalendarValue('${fullStr}', true)">${d}</button>`;
  }

  grid.innerHTML = html;
}

function updatePickerButtonLabels() {
  const dVal = document.getElementById('task-date').value;
  const btnDate = document.getElementById('btn-pick-date');
  if (dVal) {
    btnDate.textContent = `📅 ${formatHumanDateTime(new Date(`${dVal}T00:00:00`), false)}`;
    btnDate.classList.add('has-val');
  } else {
    btnDate.textContent = '📅 Выбрать дату';
    btnDate.classList.remove('has-val');
  }

  const endDVal = document.getElementById('task-end-date').value;
  const btnEndDate = document.getElementById('btn-pick-end-date');
  if (endDVal) {
    btnEndDate.textContent = `📅 ${formatHumanDateTime(new Date(`${endDVal}T00:00:00`), false)}`;
    btnEndDate.classList.add('has-val');
  } else {
    btnEndDate.textContent = '📅 Дата срока';
    btnEndDate.classList.remove('has-val');
  }
}

function renderAll() {
  renderDrawer();
  renderTodayTrophy();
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

  listEl.querySelectorAll('.drawer-item').forEach(item => {
    item.addEventListener('click', () => {
      activeView = item.getAttribute('data-view');
      closeDrawer(true);
      renderAll();
    });
  });
}

function renderTodayTrophy() {
  const todayStr = getLocalTodayStr();
  const doneToday = tasks.filter(t => {
    if (!t.completed || !t.completedAt) return false;
    const compDate = new Date(t.completedAt);
    compDate.setMinutes(compDate.getMinutes() - compDate.getTimezoneOffset());
    return compDate.toISOString().slice(0, 10) === todayStr;
  });

  document.getElementById('today-count').textContent = doneToday.length;
  document.getElementById('today-modal-count').textContent = doneToday.length;

  const listEl = document.getElementById('today-modal-list');
  if (doneToday.length === 0) {
    listEl.innerHTML = '<li style="color:var(--text-muted); font-size:0.86rem; text-align:center; padding:14px 0;">Сегодня пока нет завершенных задач.</li>';
    return;
  }

  listEl.innerHTML = doneToday.map(t => {
    const firstLine = t.text.split('\n').map(l => l.trim()).filter(Boolean).at(0) || t.text;
    return `
      <li class="today-clickable-item" onclick="openTodayTaskDetail('${t.id}')">
        <span class="today-item-check">✓</span>
        <span class="today-item-title">${escapeHtml(firstLine)}</span>
      </li>
    `;
  }).join('');
}

window.openTodayTaskDetail = function(id) {
  document.getElementById('today-modal').classList.add('hidden');
  openTaskScreen(id);
};

function compareActiveTasks(a, b) {
  if (sortMode === 'created_asc') return Number(a.id) - Number(b.id);
  if (sortMode === 'created_desc') return Number(b.id) - Number(a.id);
  if (sortMode === 'notify') {
    const nA = a.notifyAt ? new Date(a.notifyAt).getTime() : null;
    const nB = b.notifyAt ? new Date(b.notifyAt).getTime() : null;
    if (nA && nB) return nA - nB;
    if (nA && !nB) return -1;
    if (!nA && nB) return 1;
    return Number(a.id) - Number(b.id);
  }
  const dA = getTaskDeadlineDate(a);
  const dB = getTaskDeadlineDate(b);
  if (dA && dB) return dA.getTime() - dB.getTime();
  if (dA && !dB) return -1;
  if (!dA && dB) return 1;
  return Number(a.id) - Number(b.id);
}

function isLongTaskText(text) {
  const linesCount = text.split('\n').length;
  return linesCount > 3 || text.length > 140;
}

window.toggleTaskCollapse = async function(id) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;
  task.collapsed = !task.collapsed;
  saveState();
  await writeTaskFile(task);
  renderTasksList();
};

function buildTaskCardHtml(task, now) {
  const overdue = isTaskOverdue(task, now);
  const inProg = isTaskInProgress(task, now);
  const deadline = getTaskDeadlineDate(task);
  const statusClass = task.completed ? 'completed' : (overdue ? 'overdue' : (inProg ? 'in-progress' : ''));

  let timeLabel = '';
  if (task.completed) {
    timeLabel = `Выполнено: ${formatHumanDateTime(new Date(task.completedAt), true)}`;
  } else if (overdue) {
    timeLabel = task.allDayDate && !task.endAt
      ? `до ${formatHumanDateTime(new Date(`${task.allDayDate}T00:00:00`), false)}`
      : `до ${formatHumanDateTime(deadline, true)}`;
  } else if (task.endAt && task.notifyAt) {
    timeLabel = `${formatHumanDateTime(new Date(task.notifyAt), true)} → до ${formatHumanDateTime(deadline, true)}`;
  } else if (task.endAt) {
    timeLabel = `до ${formatHumanDateTime(deadline, true)}`;
  } else if (task.notifyAt) {
    timeLabel = formatHumanDateTime(new Date(task.notifyAt), true);
  } else if (task.allDayDate) {
    timeLabel = formatHumanDateTime(new Date(`${task.allDayDate}T00:00:00`), false);
  }

  const showCategory = task.category && task.category !== 'Default';
  const canCollapse = isLongTaskText(task.text);
  const isCollapsed = canCollapse && Boolean(task.collapsed);
  const showFooter = Boolean(timeLabel) || showCategory || canCollapse;

  return `
    <div class="task-card ${statusClass}" onclick="openTaskScreen('${task.id}')">
      <div class="task-check-wrap" onclick="event.stopPropagation(); toggleTaskComplete('${task.id}')">
        <button type="button" class="task-checkbox" aria-label="Отметить выполнение">${task.completed ? '✓' : ''}</button>
      </div>
      <div class="task-content">
        <div class="task-body ${isCollapsed ? 'collapsed' : ''}">${escapeHtml(task.text)}</div>
        ${showFooter ? `
          <div class="task-footer">
            ${timeLabel ? `<span class="task-time-label">${timeLabel}</span>` : '<span></span>'}
            <div class="task-footer-right">
              ${canCollapse ? `<button type="button" class="btn-collapse-toggle" onclick="event.stopPropagation(); toggleTaskCollapse('${task.id}')">${isCollapsed ? '▸ Развернуть' : '▾ Свернуть'}</button>` : ''}
              ${showCategory ? `<span class="task-cat-small">${escapeHtml(task.category)}</span>` : ''}
            </div>
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function renderTasksList() {
  const container = document.getElementById('tasks-container');
  const titleEl = document.getElementById('current-view-title');
  const now = new Date();
  const q = searchQuery.trim().toLowerCase();

  if (q) {
    titleEl.textContent = 'Поиск';
  } else if (activeView === 'all') {
    titleEl.textContent = 'Все списки';
  } else if (activeView === 'completed') {
    titleEl.textContent = 'Завершенные';
  } else {
    titleEl.textContent = activeView;
  }

  const filtered = tasks.filter(t => {
    if (q) {
      const textMatch = t.text.toLowerCase().includes(q);
      const catMatch = (t.category || '').toLowerCase().includes(q);
      if (!textMatch && !catMatch) return false;
      if (activeView === 'completed') return t.completed;
      return !t.completed;
    }
    if (activeView === 'completed') return t.completed;
    if (t.completed) return false;
    return activeView === 'all' || t.category === activeView;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<p style="text-align:center; color:var(--text-muted); margin-top:36px; font-size:0.9rem;">${q ? 'Ничего не найдено' : 'В этом списке пока пусто'}</p>`;
    return;
  }

  if (activeView === 'completed') {
    filtered.sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt));
    container.innerHTML = filtered.map(t => buildTaskCardHtml(t, now)).join('');
    return;
  }

  if (sortMode === 'created_asc' || sortMode === 'created_desc') {
    filtered.sort(compareActiveTasks);
    container.innerHTML = filtered.map(t => buildTaskCardHtml(t, now)).join('');
    return;
  }

  const groupsMap = new Map();
  filtered.forEach(task => {
    const info = getTaskSectionInfo(task, now);
    if (!groupsMap.has(info.key)) {
      groupsMap.set(info.key, { info, items: new Array() });
    }
    groupsMap.get(info.key).items.push(task);
  });

  const sortedGroups = Array.from(groupsMap.values()).sort((a, b) => a.info.order - b.info.order);

  let html = '';
  sortedGroups.forEach(group => {
    group.items.sort(compareActiveTasks);
    html += `<div class="group-header ${group.info.cls}">${group.info.title}</div>`;
    html += group.items.map(t => buildTaskCardHtml(t, now)).join('');
  });

  container.innerHTML = html;
}

function autoResizeTextarea(el, keepCursorVisible = false) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';

  if (keepCursorVisible) {
    const screen = document.getElementById('task-screen');
    const rect = el.getBoundingClientRect();
    if (rect.bottom > window.innerHeight * 0.55) {
      screen.scrollTop += (rect.bottom - window.innerHeight * 0.45);
    }
  }
}

function pushScreenState(screenName) {
  history.pushState({ screen: screenName }, '');
}

function getCurrentFormSnapshot() {
  return JSON.stringify({
    text: document.getElementById('task-text').value.trim(),
    date: document.getElementById('task-date').value,
    time: document.getElementById('task-time').value,
    durationMode,
    duration: document.getElementById('task-duration').value,
    endDate: document.getElementById('task-end-date').value,
    endTime: document.getElementById('task-end-time').value,
    category: document.getElementById('task-category-select').value
  });
}

function hasUnsavedTaskChanges() {
  return getCurrentFormSnapshot() !== initialFormSnapshot;
}

function requestCloseTaskScreen(fromPopState = false) {
  if (hasUnsavedTaskChanges()) {
    if (fromPopState) {
      pushScreenState('task');
    }
    document.getElementById('unsaved-modal').classList.remove('hidden');
  } else {
    forceCloseTaskScreen(!fromPopState);
  }
}

function forceCloseTaskScreen(goBackHistory = true) {
  document.getElementById('unsaved-modal').classList.add('hidden');
  document.getElementById('task-screen').classList.add('hidden');
  if (goBackHistory && history.state && history.state.screen === 'task') {
    history.back();
  }
}

function closeAllOverlays() {
  document.getElementById('drawer').classList.remove('open');
  document.getElementById('drawer-overlay').classList.add('hidden');
  document.getElementById('task-screen').classList.add('hidden');
  document.getElementById('settings-screen').classList.add('hidden');
  document.getElementById('today-modal').classList.add('hidden');
  document.getElementById('calendar-modal').classList.add('hidden');
  document.getElementById('unsaved-modal').classList.add('hidden');
}

window.addEventListener('popstate', () => {
  if (!document.getElementById('unsaved-modal').classList.contains('hidden')) {
    document.getElementById('unsaved-modal').classList.add('hidden');
    pushScreenState('task');
    return;
  }
  if (!document.getElementById('calendar-modal').classList.contains('hidden')) {
    document.getElementById('calendar-modal').classList.add('hidden');
    return;
  }
  if (!document.getElementById('today-modal').classList.contains('hidden')) {
    document.getElementById('today-modal').classList.add('hidden');
    return;
  }
  if (!document.getElementById('task-screen').classList.contains('hidden')) {
    requestCloseTaskScreen(true);
    return;
  }
  if (!document.getElementById('settings-screen').classList.contains('hidden')) {
    document.getElementById('settings-screen').classList.add('hidden');
    return;
  }
  if (document.getElementById('drawer').classList.contains('open')) {
    document.getElementById('drawer').classList.remove('open');
    document.getElementById('drawer-overlay').classList.add('hidden');
  }
});

function openDrawer() {
  pushScreenState('drawer');
  document.getElementById('drawer').classList.add('open');
  document.getElementById('drawer-overlay').classList.remove('hidden');
}

function closeDrawer(useHistoryBack = true) {
  const drawer = document.getElementById('drawer');
  if (!drawer.classList.contains('open')) return;
  drawer.classList.remove('open');
  document.getElementById('drawer-overlay').classList.add('hidden');
  if (useHistoryBack && history.state && history.state.screen === 'drawer') {
    history.back();
  }
}

function populateCategorySelect(selectedCat = 'Default') {
  const select = document.getElementById('task-category-select');
  select.innerHTML = customCategories.map(c =>
    `<option value="${escapeAttr(c)}" ${c === selectedCat ? 'selected' : ''}>${escapeHtml(c)}</option>`
  ).join('');
}

window.openTaskScreen = function(editId = null) {
  const form = document.getElementById('task-form');
  const textEl = document.getElementById('task-text');
  const completedBar = document.getElementById('completed-status-bar');
  const firstDeadlineBox = document.getElementById('first-deadline-box');
  const firstDeadlineVal = document.getElementById('first-deadline-value');

  form.reset();
  document.getElementById('task-id').value = '';
  document.getElementById('task-date').value = '';
  document.getElementById('task-end-date').value = '';
  completedBar.classList.add('hidden');
  firstDeadlineBox.classList.add('hidden');
  setDurationMode('duration');

  if (editId) {
    const task = tasks.find(t => t.id === editId);
    if (!task) return;
    document.getElementById('screen-title').textContent = task.completed ? 'Завершенная задача' : 'Редактировать задачу';
    document.getElementById('task-id').value = task.id;
    textEl.value = task.text;
    populateCategorySelect(task.category);

    if (task.completed) {
      completedBar.classList.remove('hidden');
      document.getElementById('completed-status-text').textContent = `✓ Выполнено: ${formatHumanDateTime(new Date(task.completedAt), true)}`;
    }

    if (task.notifyAt) {
      const parts = task.notifyAt.split('T');
      document.getElementById('task-date').value = parts.at(0) || '';
      document.getElementById('task-time').value = (parts.at(1) || '').slice(0, 5);
    } else if (task.allDayDate) {
      document.getElementById('task-date').value = task.allDayDate;
      document.getElementById('task-time').value = '';
    }

    if (task.endAt) {
      setDurationMode('deadline');
      const endParts = task.endAt.split('T');
      document.getElementById('task-end-date').value = endParts.at(0) || '';
      document.getElementById('task-end-time').value = (endParts.at(1) || '').slice(0, 5);
    }

    const initialToken = task.firstDeadline || computeCurrentDeadlineToken(task.endAt, task.allDayDate);
    if (initialToken) {
      const currentToken = computeCurrentDeadlineToken(task.endAt, task.allDayDate);
      const isMoved = currentToken && currentToken !== initialToken;
      firstDeadlineVal.textContent = formatTokenDisplay(initialToken) + (isMoved ? ' (перенесено)' : '');
      firstDeadlineBox.classList.remove('hidden');
    }
  } else {
    document.getElementById('screen-title').textContent = 'Новая задача';
    const defaultCat = (activeView !== 'all' && activeView !== 'completed') ? activeView : 'Default';
    populateCategorySelect(defaultCat);
  }

  updatePickerButtonLabels();
  pushScreenState('task');
  document.getElementById('task-screen').classList.remove('hidden');
  autoResizeTextarea(textEl, false);
  initialFormSnapshot = getCurrentFormSnapshot();
};

function setDurationMode(mode) {
  durationMode = mode;
  document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  document.getElementById('duration-input-wrap').classList.toggle('hidden', mode !== 'duration');
  document.getElementById('deadline-input-wrap').classList.toggle('hidden', mode !== 'deadline');
}

function bindEvents() {
  document.getElementById('btn-setup-pick').addEventListener('click', selectFolderSync);
  document.getElementById('btn-setup-fallback').addEventListener('click', () => {
    localStorage.setItem('md_fs_skipped', 'true');
    document.getElementById('setup-overlay').classList.add('hidden');
  });

  document.getElementById('btn-sync-reconnect').addEventListener('click', reconnectSavedFolderSync);

  document.getElementById('btn-pick-date').addEventListener('click', () => openCustomCalendar('task-date'));
  document.getElementById('btn-pick-end-date').addEventListener('click', () => openCustomCalendar('task-end-date'));

  document.getElementById('cal-prev-month').addEventListener('click', () => {
    calCurrentMonth--;
    if (calCurrentMonth < 0) { calCurrentMonth = 11; calCurrentYear--; }
    renderCalendarGrid();
  });
  document.getElementById('cal-next-month').addEventListener('click', () => {
    calCurrentMonth++;
    if (calCurrentMonth > 11) { calCurrentMonth = 0; calCurrentYear++; }
    renderCalendarGrid();
  });
  document.getElementById('cal-btn-today').addEventListener('click', () => setCalendarValue(getLocalTodayStr(), true));
  document.getElementById('cal-btn-tomorrow').addEventListener('click', () => {
    const tmr = new Date();
    tmr.setDate(tmr.getDate() + 1);
    tmr.setMinutes(tmr.getMinutes() - tmr.getTimezoneOffset());
    setCalendarValue(tmr.toISOString().slice(0, 10), true);
  });
  document.getElementById('cal-btn-clear').addEventListener('click', () => setCalendarValue('', false));
  document.getElementById('cal-btn-close').addEventListener('click', () => closeCustomCalendar(true));

  document.getElementById('btn-unsaved-exit').addEventListener('click', () => forceCloseTaskScreen(true));
  document.getElementById('btn-unsaved-stay').addEventListener('click', () => {
    document.getElementById('unsaved-modal').classList.add('hidden');
  });

  const searchBar = document.getElementById('search-bar');
  const searchInput = document.getElementById('search-input');
  document.getElementById('btn-toggle-search').addEventListener('click', () => {
    const isHidden = searchBar.classList.toggle('hidden');
    if (!isHidden) {
      searchInput.focus();
    } else {
      searchQuery = '';
      searchInput.value = '';
      renderTasksList();
    }
  });
  searchInput.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderTasksList();
  });
  document.getElementById('btn-clear-search').addEventListener('click', () => {
    searchQuery = '';
    searchInput.value = '';
    searchBar.classList.add('hidden');
    renderTasksList();
  });

  document.getElementById('setting-sort-mode').addEventListener('change', (e) => {
    sortMode = e.target.value;
    saveState();
    renderTasksList();
  });
  document.getElementById('setting-ntfy-topic').addEventListener('input', (e) => {
    ntfyTopic = e.target.value.trim();
    saveState();
  });

  document.getElementById('btn-today-trophy').addEventListener('click', () => {
    renderTodayTrophy();
    pushScreenState('today');
    document.getElementById('today-modal').classList.remove('hidden');
  });
  document.getElementById('btn-close-today').addEventListener('click', () => {
    document.getElementById('today-modal').classList.add('hidden');
    if (history.state && history.state.screen === 'today') history.back();
  });

  const textEl = document.getElementById('task-text');
  textEl.addEventListener('input', () => autoResizeTextarea(textEl, true));
  textEl.addEventListener('focus', () => autoResizeTextarea(textEl, true));

  document.getElementById('btn-reopen-task').addEventListener('click', async () => {
    const id = document.getElementById('task-id').value;
    if (id) {
      await toggleTaskComplete(id, false);
      forceCloseTaskScreen(true);
    }
  });

  document.getElementById('btn-menu').addEventListener('click', openDrawer);
  document.getElementById('drawer-overlay').addEventListener('click', () => closeDrawer(true));

  document.getElementById('btn-open-settings').addEventListener('click', () => {
    document.getElementById('drawer').classList.remove('open');
    document.getElementById('drawer-overlay').classList.add('hidden');
    document.getElementById('setting-sort-mode').value = sortMode;
    document.getElementById('setting-ntfy-topic').value = ntfyTopic;
    pushScreenState('settings');
    document.getElementById('settings-screen').classList.remove('hidden');
  });
  document.getElementById('btn-close-settings').addEventListener('click', () => {
    document.getElementById('settings-screen').classList.add('hidden');
    if (history.state && history.state.screen === 'settings') history.back();
  });
  document.getElementById('btn-select-folder').addEventListener('click', selectFolderSync);

  document.getElementById('btn-test-notif').addEventListener('click', () => {
    Notification.requestPermission().then(perm => {
      if (perm === 'granted') {
        sendNotification({ id: 'test', text: 'Купить молоко и хлеб\nНе забыть зайти в аптеку' }, false);
      } else {
        alert('Разрешение на уведомления отклонено в настройках браузера.');
      }
    });
    if (ntfyTopic.trim()) {
      fetch(`https://ntfy.sh{encodeURIComponent(ntfyTopic.trim())}`, {
        method: 'POST',
        body: 'Фоновый канал уведомлений MD Tasker работает!',
        headers: { 'Title': encodeURIComponent('Тест фонового уведомления') }
      }).catch(() => {});
    }
  });

  document.getElementById('fab-add').addEventListener('click', () => openTaskScreen());
  document.getElementById('btn-close-screen').addEventListener('click', () => requestCloseTaskScreen(false));

  document.getElementById('btn-clear-time').addEventListener('click', () => {
    document.getElementById('task-date').value = '';
    document.getElementById('task-time').value = '';
    updatePickerButtonLabels();
  });

  document.getElementById('btn-clear-deadline').addEventListener('click', () => {
    document.getElementById('task-duration').value = '';
    document.getElementById('task-end-date').value = '';
    document.getElementById('task-end-time').value = '';
    updatePickerButtonLabels();
  });

  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => setDurationMode(btn.dataset.mode));
  });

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

  document.getElementById('btn-export').addEventListener('click', exportBackup);
  document.getElementById('btn-import').addEventListener('click', () => document.getElementById('import-file-input').click());
  document.getElementById('import-file-input').addEventListener('change', handleImportFile);
  document.getElementById('btn-import-merge').addEventListener('click', () => applyImport('merge'));
  document.getElementById('btn-import-replace').addEventListener('click', () => applyImport('replace'));
  document.getElementById('btn-import-cancel').addEventListener('click', () => document.getElementById('import-modal').classList.add('hidden'));

  document.getElementById('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('task-id').value;
    const text = document.getElementById('task-text').value.trim();
    const category = document.getElementById('task-category-select').value || 'Default';

    const dVal = document.getElementById('task-date').value;
    const tVal = document.getElementById('task-time').value;
    const todayLocal = getLocalTodayStr();

    let notifyAt = null;
    let allDayDate = null;

    if (dVal && tVal) {
      notifyAt = `${dVal}T${tVal}`;
    } else if (dVal && !tVal) {
      allDayDate = dVal;
    } else if (!dVal && tVal) {
      notifyAt = `${todayLocal}T${tVal}`;
    }

    let endAt = null;
    if (durationMode === 'duration') {
      const mins = parseInt(document.getElementById('task-duration').value, 10);
      if (mins > 0) {
        const baseTime = notifyAt
          ? new Date(notifyAt)
          : (allDayDate ? new Date(`${allDayDate}T00:00`) : new Date());
        const endObj = new Date(baseTime.getTime() + mins * 60000);
        endObj.setMinutes(endObj.getMinutes() - endObj.getTimezoneOffset());
        endAt = endObj.toISOString().slice(0, 16);
      }
    } else {
      const ed = document.getElementById('task-end-date').value;
      const et = document.getElementById('task-end-time').value;
      if (ed && et) endAt = `${ed}T${et}`;
      else if (ed) endAt = `${ed}T23:59`;
      else if (et) endAt = `${(dVal || todayLocal)}T${et}`;
    }

    const now = new Date();
    const newDeadlineToken = computeCurrentDeadlineToken(endAt, allDayDate);

    if (id) {
      const task = tasks.find(t => t.id === id);
      if (task) {
        task.text = text;
        task.category = category;
        task.allDayDate = allDayDate;
        task.notifyAt = notifyAt;
        task.endAt = endAt;
        if (!task.firstDeadline && newDeadlineToken) {
          task.firstDeadline = newDeadlineToken;
        }
        task.notified = notifyAt ? new Date(notifyAt) <= now : false;
        task.overdueNotified = isTaskOverdue(task, now);
        await saveTask(task);
      }
    } else {
      const newTask = {
        id: Date.now().toString(),
        text,
        category,
        allDayDate,
        notifyAt,
        endAt,
        firstDeadline: newDeadlineToken,
        collapsed: isLongTaskText(text),
        completed: false,
        completedAt: null,
        notified: notifyAt ? new Date(notifyAt) <= now : false,
        overdueNotified: false
      };
      newTask.overdueNotified = isTaskOverdue(newTask, now);
      tasks.push(newTask);
      await saveTask(newTask);
    }

    forceCloseTaskScreen(true);
    renderAll();
  });
}

window.toggleTaskComplete = async function(id, forceState = null) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;
  const nextState = forceState !== null ? forceState : !task.completed;
  task.completed = nextState;
  task.completedAt = nextState ? new Date().toISOString() : null;
  await saveTask(task);
  renderAll();
};

function getLocalTodayStr() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function escapeAttr(str) {
  return String(str).replace(/'/g, "\\'").replace(/"/g, '&quot;');
}
