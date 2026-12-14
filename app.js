/**
 * Conspects Mini App
 * - Loads conspects from /api/conspects
 * - Filters by search/subject/author/date
 * - Shows detail modal with photo + recognized text
 * - Allows editing recognized text and deleting a conspect
 */
(() => {
  'use strict';

  // API base URL.
  // - Empty string = same origin (works when served by FastAPI / Render).
  // - For GitHub Pages, set window.CONSPECT_API_BASE or localStorage 'conspect_api_base'
  //   to your backend URL, e.g. "https://conspect-bot.onrender.com".
  const API_BASE = (
    window.CONSPECT_API_BASE ||
    localStorage.getItem('conspect_api_base') ||
    ''
  ).replace(/\/+$/, '');

  // ----------------------------------------------------
  // State
  // ----------------------------------------------------
  const state = {
    conspects: [],
    filtered: [],
    subjects: [],
    authors: [],
    activeId: null,
    loading: false,
    searchTimer: null,
    refreshTimer: null,
    todayOnly: false,
    initData: '',
    me: { is_admin: true, source: 'direct', username: null },
  };

  // ----------------------------------------------------
  // Elements
  // ----------------------------------------------------
  const el = {
    countPill: document.getElementById('countPill'),
    searchInput: document.getElementById('searchInput'),
    clearSearchBtn: document.getElementById('clearSearchBtn'),
    subjectFilter: document.getElementById('subjectFilter'),
    authorFilter: document.getElementById('authorFilter'),
    dateFilter: document.getElementById('dateFilter'),
    resetFiltersBtn: document.getElementById('resetFiltersBtn'),
    todayBtn: document.getElementById('todayBtn'),
    emptyResetBtn: document.getElementById('emptyResetBtn'),
    activeFilters: document.getElementById('activeFilters'),

    loadingState: document.getElementById('loadingState'),
    errorState: document.getElementById('errorState'),
    errorText: document.getElementById('errorText'),
    emptyState: document.getElementById('emptyState'),
    noResultsState: document.getElementById('noResultsState'),
    cardsGrid: document.getElementById('cardsGrid'),
    retryBtn: document.getElementById('retryBtn'),

    modalOverlay: document.getElementById('modalOverlay'),
    modalCloseBtn: document.getElementById('modalCloseBtn'),
    modalId: document.getElementById('modalId'),
    modalSubjectPill: document.getElementById('modalSubjectPill'),
    modalTitle: document.getElementById('modalTitle'),
    modalImage: document.getElementById('modalImage'),
    openImageBtn: document.getElementById('openImageBtn'),
    modalDate: document.getElementById('modalDate'),
    modalSubject: document.getElementById('modalSubject'),
    modalAuthor: document.getElementById('modalAuthor'),
    modalCreated: document.getElementById('modalCreated'),
    modalText: document.getElementById('modalText'),
    copyTextBtn: document.getElementById('copyTextBtn'),
    saveTextBtn: document.getElementById('saveTextBtn'),
    deleteBtn: document.getElementById('deleteBtn'),
    saveStatus: document.getElementById('saveStatus'),

    toast: document.getElementById('toast'),
  };

  // ----------------------------------------------------
  // Telegram Mini App integration (optional)
  // ----------------------------------------------------
  function initTelegram() {
    const tg = window.Telegram && window.Telegram.WebApp;
    if (!tg) return;
    try {
      tg.ready();
      tg.expand();
      // Adapt header color a bit if possible
      if (typeof tg.setHeaderColor === 'function') {
        tg.setHeaderColor('#F6F2EA');
      }
      if (typeof tg.setBackgroundColor === 'function') {
        tg.setBackgroundColor('#F6F2EA');
      }
      // Capture initData for server-side auth
      if (tg.initData) {
        state.initData = tg.initData;
      }
    } catch (e) {
      // Ignore - not critical
      console.warn('Telegram WebApp init error:', e);
    }
  }

  // ----------------------------------------------------
  // Utilities
  // ----------------------------------------------------
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function pluralizeRecords(n) {
    const abs = Math.abs(n);
    const mod10 = abs % 10;
    const mod100 = abs % 100;
    if (mod10 === 1 && mod100 !== 11) return n + ' запись';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return n + ' записи';
    return n + ' записей';
  }

  function formatCreatedAt(iso) {
    if (!iso) return '—';
    try {
      // Stored as UTC ISO like 2026-12-14T10:00:00Z
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch (e) {
      return iso;
    }
  }

  function normalize(str) {
    return String(str || '').toLowerCase().trim();
  }

  function debounce(fn, delay) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  }

  function showToast(message, type) {
    el.toast.textContent = message;
    el.toast.className = 'toast visible ' + (type || '');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.toast.classList.remove('visible');
    }, 2600);
  }

  function setSaveStatus(message, type) {
    el.saveStatus.textContent = message || '';
    el.saveStatus.className = 'save-status ' + (type || '');
  }

  function getFilters() {
    return {
      q: el.searchInput.value.trim(),
      subject: el.subjectFilter.value.trim(),
      author: el.authorFilter.value.trim(),
      date: el.dateFilter.value.trim(),
    };
  }

  function hasActiveFilters() {
    const f = getFilters();
    return Boolean(state.todayOnly || f.q || f.subject || f.author || f.date);
  }

  function apiUrl(path) {
    if (!path) return '';
    if (/^https?:\/\//i.test(path)) return path;
    const p = path.startsWith('/') ? path : '/' + path;
    return API_BASE + p;
  }

  // ----------------------------------------------------
  // API
  // ----------------------------------------------------
  function authHeaders(extra) {
    const headers = Object.assign({ 'Accept': 'application/json' }, extra || {});
    if (state.initData) {
      headers['X-Telegram-Init-Data'] = state.initData;
    }
    return headers;
  }

  async function apiGet(path) {
    const res = await fetch(apiUrl(path), {
      headers: authHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error('HTTP ' + res.status + (text ? ': ' + text.slice(0, 200) : ''));
    }
    return res.json();
  }

  async function apiPatch(path, payload) {
    const res = await fetch(apiUrl(path), {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error('HTTP ' + res.status + (text ? ': ' + text.slice(0, 200) : ''));
    }
    return res.json();
  }

  async function apiDelete(path) {
    const res = await fetch(apiUrl(path), {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error('HTTP ' + res.status + (text ? ': ' + text.slice(0, 200) : ''));
    }
    return res.json();
  }

  function normalizeItem(item) {
    if (item && item.image_url && !/^https?:\/\//i.test(item.image_url)) {
      item.image_url = apiUrl(item.image_url);
    }
    return item;
  }

  function isWithinLastDay(item) {
    const iso = item && item.created_at;
    if (!iso) return false;
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return false;
    return (Date.now() - t) <= 24 * 60 * 60 * 1000;
  }

  function applyClientFilters(items) {
    let result = items;
    if (state.todayOnly) {
      result = result.filter(isWithinLastDay);
    }
    return result;
  }

  // ----------------------------------------------------
  // Data loading
  // ----------------------------------------------------
  async function loadConspects(opts) {
    const silent = opts && opts.silent;
    state.loading = true;
    if (!silent) showLoading();

    const f = getFilters();
    const params = new URLSearchParams();
    if (f.q) params.set('q', f.q);
    if (f.subject) params.set('subject', f.subject);
    if (f.author) params.set('author', f.author);
    if (f.date) params.set('date', f.date);

    const url = '/api/conspects' + (params.toString() ? '?' + params.toString() : '');

    try {
      const data = await apiGet(url);
      state.conspects = Array.isArray(data.items) ? data.items : [];
      state.conspects.forEach(normalizeItem);
      state.filtered = applyClientFilters(state.conspects);
      render();

      // If modal is open, sync its data (but don't clobber text being edited)
      syncModalIfOpen();
    } catch (err) {
      console.error('Failed to load conspects:', err);
      if (!silent) showError(err);
    } finally {
      state.loading = false;
    }
  }

  async function loadFilterOptions() {
    // Load subjects and authors for dropdowns (independent of current filters)
    try {
      const [subjectsRes, authorsRes] = await Promise.all([
        apiGet('/api/subjects'),
        apiGet('/api/authors'),
      ]);
      state.subjects = Array.isArray(subjectsRes.items) ? subjectsRes.items : [];
      state.authors = Array.isArray(authorsRes.items) ? authorsRes.items : [];
      populateFilterSelects();
    } catch (err) {
      // Non-critical
      console.warn('Failed to load filter options:', err);
    }
  }

  function populateFilterSelects() {
    const currentSubject = el.subjectFilter.value;
    const currentAuthor = el.authorFilter.value;

    // Subjects
    el.subjectFilter.innerHTML = '';
    const subjAll = document.createElement('option');
    subjAll.value = '';
    subjAll.textContent = 'Все предметы';
    el.subjectFilter.appendChild(subjAll);
    state.subjects.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      el.subjectFilter.appendChild(opt);
    });
    // Restore selection if still present
    if (currentSubject && state.subjects.includes(currentSubject)) {
      el.subjectFilter.value = currentSubject;
    } else {
      el.subjectFilter.value = '';
    }

    // Authors
    el.authorFilter.innerHTML = '';
    const authAll = document.createElement('option');
    authAll.value = '';
    authAll.textContent = 'Все авторы';
    el.authorFilter.appendChild(authAll);
    state.authors.forEach((a) => {
      const opt = document.createElement('option');
      opt.value = a;
      opt.textContent = a;
      el.authorFilter.appendChild(opt);
    });
    if (currentAuthor && state.authors.includes(currentAuthor)) {
      el.authorFilter.value = currentAuthor;
    } else {
      el.authorFilter.value = '';
    }
  }

  // ----------------------------------------------------
  // Rendering
  // ----------------------------------------------------
  function showLoading() {
    el.loadingState.style.display = '';
    el.errorState.style.display = 'none';
    el.emptyState.style.display = 'none';
    el.noResultsState.style.display = 'none';
    el.cardsGrid.style.display = 'none';
  }

  function showError(err) {
    el.loadingState.style.display = 'none';
    el.errorState.style.display = '';
    el.emptyState.style.display = 'none';
    el.noResultsState.style.display = 'none';
    el.cardsGrid.style.display = 'none';
    const msg = (err && err.message) ? err.message : String(err);
    el.errorText.textContent = 'Не удалось загрузить данные. ' + msg;
  }

  function render() {
    el.loadingState.style.display = 'none';
    el.errorState.style.display = 'none';

    const items = state.filtered;
    const totalLabel = pluralizeRecords(items.length);

    // When filters active, show "N записей" but also hint total context in pill
    el.countPill.textContent = totalLabel;

    renderActiveFilters();

    // Toggle clear button for search
    if (el.searchInput.value.trim()) {
      el.clearSearchBtn.classList.add('visible');
    } else {
      el.clearSearchBtn.classList.remove('visible');
    }

    if (items.length === 0) {
      el.cardsGrid.style.display = 'none';
      if (hasActiveFilters()) {
        el.emptyState.style.display = 'none';
        el.noResultsState.style.display = '';
      } else {
        el.emptyState.style.display = '';
        el.noResultsState.style.display = 'none';
      }
      return;
    }

    el.emptyState.style.display = 'none';
    el.noResultsState.style.display = 'none';
    el.cardsGrid.style.display = '';
    renderCards(items);
  }

  function renderActiveFilters() {
    const f = getFilters();
    const chips = [];

    if (state.todayOnly) {
      chips.push({ key: 'today', label: 'Период', value: 'За последние 24 часа' });
    }
    if (f.q) {
      chips.push({ key: 'q', label: 'Поиск', value: f.q });
    }
    if (f.subject) {
      chips.push({ key: 'subject', label: 'Предмет', value: f.subject });
    }
    if (f.author) {
      chips.push({ key: 'author', label: 'Автор', value: f.author });
    }
    if (f.date) {
      chips.push({ key: 'date', label: 'Дата', value: f.date });
    }

    el.activeFilters.innerHTML = '';
    if (chips.length === 0) {
      el.activeFilters.classList.remove('visible');
      return;
    }

    chips.forEach((chip) => {
      const div = document.createElement('div');
      div.className = 'filter-chip';

      const label = document.createElement('span');
      label.className = 'filter-chip-label';
      label.textContent = chip.label + ':';

      const value = document.createElement('span');
      value.textContent = chip.value;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Убрать фильтр ' + chip.label);
      btn.innerHTML = '&times;';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        clearFilter(chip.key);
      });

      div.appendChild(label);
      div.appendChild(value);
      div.appendChild(btn);
      el.activeFilters.appendChild(div);
    });

    el.activeFilters.classList.add('visible');
  }

  function clearFilter(key) {
    if (key === 'today') {
      state.todayOnly = false;
      if (el.todayBtn) el.todayBtn.classList.remove('active');
    }
    if (key === 'q') el.searchInput.value = '';
    if (key === 'subject') el.subjectFilter.value = '';
    if (key === 'author') el.authorFilter.value = '';
    if (key === 'date') el.dateFilter.value = '';
    loadConspects();
  }

  function resetFilters() {
    el.searchInput.value = '';
    el.subjectFilter.value = '';
    el.authorFilter.value = '';
    el.dateFilter.value = '';
    state.todayOnly = false;
    if (el.todayBtn) el.todayBtn.classList.remove('active');
    loadConspects();
  }

  function renderCards(items) {
    el.cardsGrid.innerHTML = '';

    items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'conspect-card';
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', 'Открыть конспект: ' + (item.subject || 'Без предмета'));
      card.dataset.id = String(item.id);

      // Thumbnail
      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'card-thumb-wrap';

      if (item.image_url) {
        const img = document.createElement('img');
        img.className = 'card-thumb';
        img.src = item.image_url;
        img.alt = 'Фото конспекта: ' + (item.subject || '');
        img.loading = 'lazy';
        img.onerror = () => {
          // Replace with fallback on error
          thumbWrap.innerHTML = '';
          thumbWrap.appendChild(buildThumbFallback());
          thumbWrap.appendChild(buildDateBadge(item.conspect_date));
        };
        thumbWrap.appendChild(img);
      } else {
        thumbWrap.appendChild(buildThumbFallback());
      }

      thumbWrap.appendChild(buildDateBadge(item.conspect_date));

      // Body
      const body = document.createElement('div');
      body.className = 'card-body';

      const top = document.createElement('div');
      top.className = 'card-top';

      const subject = document.createElement('h3');
      subject.className = 'card-subject';
      subject.textContent = item.subject || 'Без предмета';

      const id = document.createElement('span');
      id.className = 'card-id';
      id.textContent = '#' + item.id;

      top.appendChild(subject);
      top.appendChild(id);

      // Author row
      const authorRow = document.createElement('div');
      authorRow.className = 'card-author';
      authorRow.innerHTML =
        '<span class="card-author-icon" aria-hidden="true">' +
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 12C14.2091 12 16 10.2091 16 8C16 5.79086 14.2091 4 12 4C9.79086 4 8 5.79086 8 8C8 10.2091 9.79086 12 12 12Z" stroke="currentColor" stroke-width="1.5"/><path d="M4 20C4 16.6863 7.58172 14 12 14C16.4183 14 20 16.6863 20 20" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>' +
        '</span>';
      const authorName = document.createElement('span');
      authorName.className = 'card-author-name';
      authorName.textContent = item.author_name || 'Неизвестный автор';
      authorRow.appendChild(authorName);

      // Snippet
      const snippet = document.createElement('p');
      const text = (item.ocr_text || '').trim();
      if (text) {
        snippet.className = 'card-snippet';
        snippet.textContent = text;
      } else {
        snippet.className = 'card-snippet card-snippet-empty';
        snippet.textContent = 'Текст не распознан. Откройте конспект, чтобы добавить его вручную.';
      }

      // Footer
      const footer = document.createElement('div');
      footer.className = 'card-footer';

      const tag = document.createElement('span');
      tag.className = 'card-subject-tag';
      tag.textContent = item.subject || 'Без предмета';
      tag.title = item.subject || 'Без предмета';

      const hint = document.createElement('span');
      hint.className = 'card-open-hint';
      hint.textContent = 'Открыть →';

      footer.appendChild(tag);
      footer.appendChild(hint);

      body.appendChild(top);
      body.appendChild(authorRow);
      body.appendChild(snippet);
      body.appendChild(footer);

      card.appendChild(thumbWrap);
      card.appendChild(body);

      card.addEventListener('click', () => openModal(item.id));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openModal(item.id);
        }
      });

      el.cardsGrid.appendChild(card);
    });
  }

  function buildDateBadge(dateStr) {
    const badge = document.createElement('div');
    badge.className = 'card-date-badge';
    badge.textContent = dateStr || 'Без даты';
    return badge;
  }

  function buildThumbFallback() {
    const fallback = document.createElement('div');
    fallback.className = 'card-thumb-fallback';
    fallback.innerHTML =
      '<svg width="42" height="42" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<rect x="3" y="4" width="18" height="16" rx="2.5" stroke="currentColor" stroke-width="1.4"/>' +
      '<path d="M7 14L10 11L12 13L14 10L17 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="8.5" cy="8.5" r="1" fill="currentColor"/>' +
      '</svg>' +
      '<span>Фото недоступно</span>';
    return fallback;
  }

  // ----------------------------------------------------
  // Modal
  // ----------------------------------------------------
  function getConspectById(id) {
    return state.conspects.find((c) => Number(c.id) === Number(id)) || null;
  }

  function openModal(id) {
    const item = getConspectById(id);
    if (!item) return;

    state.activeId = Number(id);
    setSaveStatus('', '');

    el.modalId.textContent = '#' + item.id;
    el.modalSubjectPill.textContent = item.subject || 'Без предмета';
    el.modalTitle.textContent = item.subject || 'Конспект';

    el.modalDate.textContent = item.conspect_date || '—';
    el.modalSubject.textContent = item.subject || '—';
    el.modalAuthor.textContent = item.author_name || '—';
    el.modalCreated.textContent = formatCreatedAt(item.created_at);

    el.modalText.value = item.ocr_text || '';

    // Image
    if (item.image_url) {
      el.modalImage.src = item.image_url;
      el.modalImage.alt = 'Фото конспекта: ' + (item.subject || '');
      el.modalImage.style.display = '';
      el.openImageBtn.style.display = '';
      el.openImageBtn.onclick = () => {
        window.open(item.image_url, '_blank', 'noopener');
      };
    } else {
      el.modalImage.removeAttribute('src');
      el.modalImage.alt = 'Фото недоступно';
      el.modalImage.style.display = 'none';
      el.openImageBtn.style.display = 'none';
      el.openImageBtn.onclick = null;
    }

    // Admin controls
    const canManage = !state.me || state.me.is_admin;
    el.deleteBtn.style.display = canManage ? '' : 'none';

    el.modalOverlay.classList.add('open');
    el.modalOverlay.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';

    // Scroll modal content to top
    const body = document.querySelector('.modal-body');
    if (body) body.scrollTop = 0;
    el.modalOverlay.scrollTop = 0;
  }

  function closeModal() {
    el.modalOverlay.classList.remove('open');
    el.modalOverlay.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    state.activeId = null;
    setSaveStatus('', '');
  }

  function isModalOpen() {
    return el.modalOverlay.classList.contains('open');
  }

  function syncModalIfOpen() {
    if (!isModalOpen() || !state.activeId) return;
    const item = getConspectById(state.activeId);
    if (!item) {
      closeModal();
      showToast('Этот конспект был удалён', 'error');
      return;
    }
    // Update metadata but don't overwrite text editor (user may be typing)
    el.modalId.textContent = '#' + item.id;
    el.modalSubjectPill.textContent = item.subject || 'Без предмета';
    el.modalTitle.textContent = item.subject || 'Конспект';
    el.modalDate.textContent = item.conspect_date || '—';
    el.modalSubject.textContent = item.subject || '—';
    el.modalAuthor.textContent = item.author_name || '—';
    el.modalCreated.textContent = formatCreatedAt(item.created_at);
  }

  // ----------------------------------------------------
  // Actions
  // ----------------------------------------------------
  async function saveText() {
    const id = state.activeId;
    if (!id) return;

    const newText = el.modalText.value;
    el.saveTextBtn.disabled = true;
    setSaveStatus('Сохраняем...', 'pending');

    try {
      const updated = await apiPatch('/api/conspects/' + id, { ocr_text: newText });
      normalizeItem(updated);

      // Update local state
      const idx = state.conspects.findIndex((c) => Number(c.id) === Number(id));
      if (idx !== -1) {
        state.conspects[idx] = { ...state.conspects[idx], ...updated };
      }

      // Re-render cards to reflect updated snippet
      render();
      // Re-sync modal with updated data
      const fresh = getConspectById(id);
      if (fresh) {
        el.modalText.value = fresh.ocr_text || '';
      }

      setSaveStatus('Сохранено', 'success');
      showToast('Текст сохранён', 'success');
    } catch (err) {
      console.error('Save failed:', err);
      setSaveStatus('Ошибка сохранения: ' + (err.message || err), 'error');
      showToast('Не удалось сохранить текст', 'error');
    } finally {
      el.saveTextBtn.disabled = false;
    }
  }

  async function deleteConspect() {
    const id = state.activeId;
    if (!id) return;
    const item = getConspectById(id);
    const name = item ? (item.subject || 'конспект') : 'конспект';

    const ok = window.confirm('Удалить конспект «' + name + '» (#' + id + ')?\n\nФото и текст будут удалены из базы.');
    if (!ok) return;

    el.deleteBtn.disabled = true;
    try {
      await apiDelete('/api/conspects/' + id);
      state.conspects = state.conspects.filter((c) => Number(c.id) !== Number(id));
      closeModal();
      render();
      // Refresh filter options because subject/author may disappear
      loadFilterOptions();
      showToast('Конспект удалён', 'success');
    } catch (err) {
      console.error('Delete failed:', err);
      showToast('Не удалось удалить: ' + (err.message || err), 'error');
    } finally {
      el.deleteBtn.disabled = false;
    }
  }

  async function copyText() {
    const text = el.modalText.value || '';
    if (!text.trim()) {
      showToast('Нет текста для копирования', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('Текст скопирован', 'success');
    } catch (e) {
      // Fallback
      el.modalText.select();
      try {
        document.execCommand('copy');
        showToast('Текст скопирован', 'success');
      } catch (e2) {
        showToast('Не удалось скопировать', 'error');
      }
      // restore cursor to end
      el.modalText.setSelectionRange(el.modalText.value.length, el.modalText.value.length);
    }
  }

  // ----------------------------------------------------
  // Events
  // ----------------------------------------------------
  function bindEvents() {
    // Search
    const onSearch = debounce(() => {
      loadConspects();
    }, 350);

    el.searchInput.addEventListener('input', () => {
      // Toggle clear button immediately
      if (el.searchInput.value.trim()) {
        el.clearSearchBtn.classList.add('visible');
      } else {
        el.clearSearchBtn.classList.remove('visible');
      }
      onSearch();
    });

    el.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        el.searchInput.value = '';
        el.clearSearchBtn.classList.remove('visible');
        loadConspects();
      }
    });

    el.clearSearchBtn.addEventListener('click', () => {
      el.searchInput.value = '';
      el.clearSearchBtn.classList.remove('visible');
      loadConspects();
      el.searchInput.focus();
    });

    // Filters
    el.subjectFilter.addEventListener('change', () => loadConspects());
    el.authorFilter.addEventListener('change', () => loadConspects());

    const onDateInput = debounce(() => loadConspects(), 400);
    el.dateFilter.addEventListener('input', onDateInput);
    el.dateFilter.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadConspects();
      }
    });

    el.resetFiltersBtn.addEventListener('click', resetFilters);
    el.emptyResetBtn.addEventListener('click', resetFilters);
    if (el.todayBtn) {
      el.todayBtn.addEventListener('click', () => {
        state.todayOnly = !state.todayOnly;
        el.todayBtn.classList.toggle('active', state.todayOnly);
        if (state.todayOnly) {
          // "За сутки" means last 24 hours; clear manual date filter to avoid confusion
          el.dateFilter.value = '';
        }
        loadConspects();
      });
    }
    el.retryBtn.addEventListener('click', () => {
      loadConspects();
      loadFilterOptions();
    });

    // API base config (for GitHub Pages deployment)
    const apiBaseInput = document.getElementById('apiBaseInput');
    const saveApiBaseBtn = document.getElementById('saveApiBaseBtn');
    if (apiBaseInput) {
      apiBaseInput.value = API_BASE;
    }
    if (saveApiBaseBtn) {
      saveApiBaseBtn.addEventListener('click', () => {
        const val = ((apiBaseInput && apiBaseInput.value) || '').trim().replace(/\/+$/, '');
        if (val) {
          localStorage.setItem('conspect_api_base', val);
        } else {
          localStorage.removeItem('conspect_api_base');
        }
        showToast('Адрес сервера сохранён. Перезагружаю...', 'success');
        setTimeout(() => window.location.reload(), 400);
      });
    }

    // Modal
    el.modalCloseBtn.addEventListener('click', closeModal);
    el.modalOverlay.addEventListener('click', (e) => {
      if (e.target === el.modalOverlay) closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isModalOpen()) {
        closeModal();
      }
    });

    el.saveTextBtn.addEventListener('click', saveText);
    el.deleteBtn.addEventListener('click', deleteConspect);
    el.copyTextBtn.addEventListener('click', copyText);

    // Ctrl/Cmd+S to save when modal is open
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (isModalOpen()) {
          e.preventDefault();
          saveText();
        }
      }
    });
  }

  async function loadMe() {
    try {
      const me = await apiGet('/api/me');
      state.me = me || state.me;
    } catch (e) {
      // Default to direct/browser mode (server allows delete in direct mode)
      console.warn('Failed to load /api/me:', e);
      state.me = { is_admin: true, source: 'direct', username: null };
    }
    renderMe();
  }

  function renderMe() {
    const badge = document.getElementById('roleBadge');
    if (!badge) return;
    if (state.me && state.me.source === 'telegram') {
      badge.style.display = 'inline-flex';
      if (state.me.is_admin) {
        badge.textContent = 'Администратор';
        badge.className = 'role-badge role-badge-admin';
      } else {
        badge.textContent = 'Просмотр';
        badge.className = 'role-badge';
      }
    } else {
      // Direct browser mode - show nothing special
      badge.style.display = 'none';
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    state.refreshTimer = setInterval(() => {
      // Silent refresh to pick up new conspects added by users
      loadConspects({ silent: true });
      loadFilterOptions();
    }, 20000);
  }

  function stopAutoRefresh() {
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
  }

  // ----------------------------------------------------
  // Init
  // ----------------------------------------------------
  async function init() {
    initTelegram();
    bindEvents();
    await loadMe();
    await Promise.all([loadConspects(), loadFilterOptions()]);
    startAutoRefresh();

    // Refresh when user returns to the tab/app
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        loadConspects({ silent: true });
        loadFilterOptions();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
