/* ============================================================
   app.js — My Truth or Dare
   Единый namespace MTD. Утилиты, хранилище, движок и UI.
   ============================================================ */
(function () {
  'use strict';

  const MTD = window.MTD = window.MTD || {};
  const TEST_MODE = new URLSearchParams(location.search).get('test') === '1';

  const APP_VERSION = '1.3';
  const SCHEMA_VERSION = 1;
  const STORAGE_KEY = 'mtd-app-v1';
  const MEDIA_DB_NAME = 'mtd-media';
  const MEDIA_STORE_NAME = 'media';
  const MEDIA_LIMIT = 500 * 1024 * 1024;
  const NAME_MAX = 60;
  const PLAYER_NAME_MAX = 40;
  const CARD_TEXT_MAX = 1200;

  const DIFFICULTIES = ['easy', 'medium', 'hard', 'impossible'];
  const TYPES = ['truth', 'action', 'universal'];
  const DIFF_LABELS = { easy: 'Лёгкая', medium: 'Средняя', hard: 'Сложная', impossible: 'Невозможная' };
  const TYPE_LABELS = { truth: 'Правда', action: 'Действие', universal: 'Универсальная' };

  // Вероятности выбора сложности при выбранной сложности игры (раздел 4.1).
  const WEIGHTS = {
    easy: { easy: 65, medium: 25, hard: 10, impossible: 0 },
    medium: { easy: 35, medium: 40, hard: 20, impossible: 5 },
    hard: { easy: 5, medium: 20, hard: 40, impossible: 35 },
    impossible: { easy: 0, medium: 10, hard: 25, impossible: 65 }
  };

  const DEFAULT_SETTINGS = {
    defaultPoints: { easy: 1, medium: 2, hard: 3, impossible: 5 },
    defaultRules: { player: false, global: false },
    defaultAllowUniversal: true
  };

  // ------------------------------------------------------------
  // Утилиты
  // ------------------------------------------------------------
  const utils = {};

  /** Экранирует пользовательскую строку для вставки в HTML. */
  utils.esc = function (value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  };

  /** Генерирует UUID (или близкий к нему уникальный идентификатор). */
  utils.uid = function () {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      try { return window.crypto.randomUUID(); } catch (e) { /* fallback ниже */ }
    }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + '-' + Math.random().toString(36).slice(2, 10);
  };

  /** Приводит значение к целому числу в заданном диапазоне. */
  utils.clampInt = function (value, min, max, fallback) {
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n)) return fallback == null ? min : fallback;
    return Math.min(max, Math.max(min, n));
  };

  /** Проверяет, что строка является допустимой сложностью. */
  utils.isDifficulty = function (value) { return DIFFICULTIES.indexOf(value) !== -1; };

  /** Проверяет, что строка является допустимым типом карточки. */
  utils.isType = function (value) { return TYPES.indexOf(value) !== -1; };

  /** Форматирует размер в байтах. */
  utils.formatBytes = function (bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' Б';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' КБ';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' МБ';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' ГБ';
  };

  /** Глубокое клонирование простых данных. */
  utils.clone = function (value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  };

  /** Безопасный URL только для http/https. */
  utils.safeHttpUrl = function (value) {
    try {
      const url = new URL(String(value), location.href);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    } catch (e) { /* ignore */ }
    return '';
  };

  /** Определяет вид медиа по расширению ссылки. */
  utils.guessKindFromUrl = function (value) {
    const clean = String(value || '').split('?')[0].split('#')[0].toLowerCase();
    return /\.(mp4|webm|ogg|ogv|mov|m4v|avi|mkv)$/.test(clean) ? 'video' : 'image';
  };

  /** Возвращает подпись очков со знаком. */
  utils.signed = function (value) {
    const n = Number(value) || 0;
    return n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0';
  };

  /** Склонение существительных для интерфейса. */
  utils.plural = function (n, one, few, many) {
    const abs = Math.abs(Number(n) || 0) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return many;
    if (last === 1) return one;
    if (last >= 2 && last <= 4) return few;
    return many;
  };

  /** Имя файла экспорта: my-truth-or-dare-YYYYMMDD-HHmm.json. */
  utils.exportFilename = function (date) {
    const d = date || new Date();
    const p = function (v) { return String(v).padStart(2, '0'); };
    return 'my-truth-or-dare-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
  };

  /** Скачивает объект как JSON-файл. */
  utils.downloadJSON = function (obj, filename) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  };

  // ------------------------------------------------------------
  // Состояние и localStorage
  // ------------------------------------------------------------
  let state = null;
  /** Флаг полного сброса: пока он поднят, state не сохраняется (иначе pagehide вернёт данные). */
  let resetting = false;

  /** Возвращает пустую структуру приложения. */
  function defaultState() {
    return {
      version: 1,
      categories: [],
      cards: [],
      companies: [],
      settings: utils.clone(DEFAULT_SETTINGS),
      activeSession: null
    };
  }

  /** Карты стоковых сущностей по id (единственный источник защиты). */
  function stockMaps() {
    const stock = MTD.stockData || { categories: [], cards: [] };
    const categories = new Map();
    const cards = new Map();
    (stock.categories || []).forEach(function (cat) { categories.set(cat.id, cat); });
    (stock.cards || []).forEach(function (card) { cards.set(card.id, card); });
    return { categories: categories, cards: cards };
  }

  /**
   * Добавляет недостающие стоковые категории и карточки и возвращает
   * неизменные поля уже существующих стоковых сущностей. Флаг isStock
   * выставляется только по id из MTD.stockData — импорт и правка
   * localStorage не могут подделать или отключить защиту.
   */
  function ensureStock(st) {
    if (!Array.isArray(st.categories)) st.categories = [];
    if (!Array.isArray(st.cards)) st.cards = [];
    const before = JSON.stringify({ categories: st.categories, cards: st.cards });
    const maps = stockMaps();
    maps.categories.forEach(function (stockCat, id) {
      const existing = st.categories.find(function (c) { return c.id === id; });
      if (existing) {
        if (existing.name !== stockCat.name) existing.name = stockCat.name;
        if (existing.isStock !== true) existing.isStock = true;
        // Выключение категории — пользовательская настройка, а не защищаемое поле.
        if (typeof existing.isDisabled !== 'boolean') existing.isDisabled = false;
      } else {
        const copy = utils.clone(stockCat);
        if (typeof copy.isDisabled !== 'boolean') copy.isDisabled = false;
        st.categories.push(copy);
      }
    });
    maps.cards.forEach(function (stockCard, id) {
      const existing = st.cards.find(function (c) { return c.id === id; });
      if (existing) {
        if (existing.categoryId !== stockCard.categoryId) existing.categoryId = stockCard.categoryId;
        if (existing.type !== stockCard.type) existing.type = stockCard.type;
        if (existing.difficulty !== stockCard.difficulty) existing.difficulty = stockCard.difficulty;
        if (existing.text !== stockCard.text) existing.text = stockCard.text;
        if (existing.timer !== stockCard.timer) existing.timer = stockCard.timer;
        if (existing.isStock !== true) existing.isStock = true;
        if (typeof existing.isArchived !== 'boolean') existing.isArchived = !!existing.isArchived;
        if (!Array.isArray(existing.media) || existing.media.length) existing.media = [];
      } else {
        st.cards.push(utils.clone(stockCard));
      }
    });
    return JSON.stringify({ categories: st.categories, cards: st.cards }) !== before;
  }

  /**
   * Нормализует активную сессию. Повреждённая или несовместимая сессия
   * отбрасывается, чтобы игра не «залипла» на несуществующих данных.
   */
  function normalizeActiveSession(raw, st) {
    if (!raw || typeof raw !== 'object' || raw.status !== 'active') return null;
    const enabledCategoryIds = new Set(st.categories.filter(function (c) { return !c.isDisabled; }).map(function (c) { return c.id; }));
    const categoryIds = (Array.isArray(raw.categoryIds) ? raw.categoryIds : []).filter(function (id) {
      return typeof id === 'string' && enabledCategoryIds.has(id);
    });
    const cardIds = new Set(st.cards.map(function (c) { return c.id; }));
    const players = (Array.isArray(raw.players) ? raw.players : [])
      .filter(function (p) { return p && typeof p.name === 'string' && p.name.trim(); })
      .map(function (p) {
        return {
          id: typeof p.id === 'string' && p.id ? p.id : utils.uid(),
          name: String(p.name).trim().slice(0, PLAYER_NAME_MAX),
          score: utils.clampInt(p.score, -999999999, 999999999, 0),
          completed: utils.clampInt(p.completed, 0, 999999999, 0),
          failed: utils.clampInt(p.failed, 0, 999999999, 0),
          lastType: p.lastType === 'truth' || p.lastType === 'action' ? p.lastType : null
        };
      });
    if (players.length < 2 || players.length > 12) return null;
    const turns = (Array.isArray(raw.turns) ? raw.turns : []).filter(function (turn) {
      return turn && typeof turn === 'object' && typeof turn.cardText === 'string';
    }).map(function (turn) {
      return {
        playerId: typeof turn.playerId === 'string' ? turn.playerId : '',
        playerName: String(turn.playerName || '').slice(0, PLAYER_NAME_MAX),
        cardId: typeof turn.cardId === 'string' ? turn.cardId : '',
        cardText: String(turn.cardText || '').slice(0, CARD_TEXT_MAX),
        chosenType: turn.chosenType === 'action' ? 'action' : 'truth',
        difficulty: utils.isDifficulty(turn.difficulty) ? turn.difficulty : 'easy',
        points: utils.clampInt(turn.points, -999999999, 999999999, 0),
        completed: !!turn.completed,
        iteration: utils.clampInt(turn.iteration, 1, 999999, 1)
      };
    });
    const rawCurrentCardId = typeof raw.currentCardId === 'string' && cardIds.has(raw.currentCardId)
      ? raw.currentCardId
      : null;
    const rawCurrentCard = rawCurrentCardId ? st.cards.find(function (c) { return c.id === rawCurrentCardId; }) : null;
    const currentCardId = rawCurrentCard && enabledCategoryIds.has(rawCurrentCard.categoryId) ? rawCurrentCardId : null;
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : utils.uid(),
      status: 'active',
      categoryIds: categoryIds,
      difficulty: utils.isDifficulty(raw.difficulty) ? raw.difficulty : 'easy',
      allowUniversal: raw.allowUniversal !== false,
      rules: {
        player: !!(raw.rules && raw.rules.player),
        global: !!(raw.rules && raw.rules.global)
      },
      points: {
        easy: utils.clampInt(raw.points && raw.points.easy, 0, 999999, 1),
        medium: utils.clampInt(raw.points && raw.points.medium, 0, 999999, 2),
        hard: utils.clampInt(raw.points && raw.points.hard, 0, 999999, 3),
        impossible: utils.clampInt(raw.points && raw.points.impossible, 0, 999999, 5)
      },
      players: players,
      currentIdx: utils.clampInt(raw.currentIdx, 0, players.length - 1, 0),
      iteration: utils.clampInt(raw.iteration, 1, 999999, 1),
      usedCardIds: (Array.isArray(raw.usedCardIds) ? raw.usedCardIds : []).filter(function (id) {
        return typeof id === 'string' && cardIds.has(id);
      }),
      lastGlobalType: raw.lastGlobalType === 'truth' || raw.lastGlobalType === 'action' ? raw.lastGlobalType : null,
      currentCardId: currentCardId,
      currentChosenType: currentCardId ? (raw.currentChosenType === 'action' ? 'action' : 'truth') : null,
      turns: turns
    };
  }

  /** Нормализует загруженное состояние и настройки. */
  function migrateState(raw) {
    const st = Object.assign(defaultState(), raw || {});
    st.version = 1;
    st.categories = Array.isArray(st.categories) ? st.categories.filter(function (c) {
      return c && typeof c.id === 'string' && typeof c.name === 'string';
    }) : [];
    st.cards = Array.isArray(st.cards) ? st.cards.filter(function (c) {
      return c && typeof c.id === 'string' && typeof c.categoryId === 'string' && typeof c.text === 'string';
    }) : [];
    st.companies = Array.isArray(st.companies) ? st.companies.filter(function (c) {
      return c && typeof c.id === 'string' && typeof c.name === 'string' && Array.isArray(c.players);
    }) : [];
    const maps = stockMaps();
    st.categories.forEach(function (cat) {
      // Стоковость определяется только по id из data.js, а не по полю из файла/хранилища.
      cat.isStock = maps.categories.has(cat.id);
      cat.isDisabled = !!cat.isDisabled;
    });
    st.cards.forEach(function (card) {
      card.type = utils.isType(card.type) ? card.type : 'universal';
      card.difficulty = utils.isDifficulty(card.difficulty) ? card.difficulty : 'easy';
      card.timer = card.timer == null ? null : utils.clampInt(card.timer, 0, 600, null);
      card.media = Array.isArray(card.media) ? card.media : [];
      card.isStock = maps.cards.has(card.id);
      card.isArchived = !!card.isArchived;
    });
    st.companies.forEach(function (company) {
      company.name = company.name.trim().slice(0, NAME_MAX);
      company.players = company.players.filter(function (p) { return p && typeof p.name === 'string'; }).map(function (p) {
        return { id: typeof p.id === 'string' ? p.id : utils.uid(), name: p.name.trim().slice(0, PLAYER_NAME_MAX) };
      });
    });
    const s = st.settings || {};
    st.settings = {
      defaultPoints: {
        easy: utils.clampInt(s.defaultPoints && s.defaultPoints.easy, 0, 999999, 1),
        medium: utils.clampInt(s.defaultPoints && s.defaultPoints.medium, 0, 999999, 2),
        hard: utils.clampInt(s.defaultPoints && s.defaultPoints.hard, 0, 999999, 3),
        impossible: utils.clampInt(s.defaultPoints && s.defaultPoints.impossible, 0, 999999, 5)
      },
      defaultRules: {
        player: !!(s.defaultRules && s.defaultRules.player),
        global: !!(s.defaultRules && s.defaultRules.global)
      },
      defaultAllowUniversal: s.defaultAllowUniversal !== false
    };
    st.activeSession = normalizeActiveSession(st.activeSession, st);
    return st;
  }

  /** Загружает состояние из localStorage, при необходимости создаёт стоковые данные. */
  function loadState() {
    let parsed = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) parsed = JSON.parse(raw);
    } catch (e) {
      console.warn('Не удалось прочитать localStorage:', e);
    }
    if (!parsed) {
      state = defaultState();
      ensureStock(state);
      saveState();
      return state;
    }
    state = migrateState(parsed);
    ensureStock(state);
    // Повторная нормализация после восстановления стоковых категорий и карточек.
    state.activeSession = normalizeActiveSession(state.activeSession, state);
    // Сохраняем результат миграции и восстановления, чтобы исправления не терялись.
    saveState();
    return state;
  }

  /** Сохраняет состояние в localStorage. */
  function saveState() {
    if (resetting) return false;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      console.error('Не удалось сохранить состояние:', e);
      return false;
    }
  }

  /** Возвращает текущее состояние (для тестов и внутренних модулей). */
  function getState() { return state; }

  /** Заменяет текущее состояние. */
  function setState(next) { state = next; return state; }

  /** Включённые категории: только они участвуют в игре и экспорте. */
  function enabledCategories() {
    return state.categories.filter(function (c) { return !c.isDisabled; });
  }

  /** Карточки включённых категорий: единый пул для игрового движка. */
  function enabledCards() {
    const ids = new Set(enabledCategories().map(function (c) { return c.id; }));
    return state.cards.filter(function (card) { return ids.has(card.categoryId); });
  }

  /**
   * Убирает выключенные категории из активной сессии и сбрасывает
   * текущую карточку, если её категорию выключили. Возвращает true при изменениях.
   */
  function syncActiveSessionWithCategories() {
    const session = state.activeSession;
    if (!session || session.status !== 'active') return false;
    const enabled = new Set(enabledCategories().map(function (c) { return c.id; }));
    const before = Array.isArray(session.categoryIds) ? session.categoryIds : [];
    const after = before.filter(function (id) { return enabled.has(id); });
    let changed = after.length !== before.length;
    session.categoryIds = after;
    if (session.currentCardId) {
      const card = state.cards.find(function (c) { return c.id === session.currentCardId; });
      if (!card || !enabled.has(card.categoryId)) {
        session.currentCardId = null;
        session.currentChosenType = null;
        changed = true;
      }
    }
    return changed;
  }

  // ------------------------------------------------------------
  // IndexedDB для медиа
  // ------------------------------------------------------------
  let dbPromise = null;

  /** Открывает базу медиа mtd-media / media. */
  function openMediaDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('IndexedDB недоступен')); return; }
      let req;
      try { req = indexedDB.open(MEDIA_DB_NAME, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        const db = req.result;
        if (!db.objectStoreNames.contains(MEDIA_STORE_NAME)) db.createObjectStore(MEDIA_STORE_NAME);
      };
      req.onsuccess = function () {
        const db = req.result;
        // Если другая вкладка удаляет базу (полный сброс), освобождаем соединение.
        db.onversionchange = function () {
          try { db.close(); } catch (e) { /* ignore */ }
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = function () { reject(req.error || new Error('Ошибка IndexedDB')); };
      req.onblocked = function () { reject(new Error('IndexedDB заблокирован')); };
    });
    dbPromise.catch(function () { dbPromise = null; });
    return dbPromise;
  }

  /** Выполняет операцию над store медиа. */
  function mediaTx(mode, fn) {
    return openMediaDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(MEDIA_STORE_NAME, mode);
        const store = tx.objectStore(MEDIA_STORE_NAME);
        let result;
        try { result = fn(store); } catch (e) { reject(e); return; }
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = function () { reject(tx.error || new Error('Ошибка транзакции')); };
        tx.onabort = function () { reject(tx.error || new Error('Транзакция отменена')); };
      });
    });
  }

  /** Сохраняет Blob в IndexedDB под строковым ключом. */
  function idbPutMedia(key, blob) {
    return mediaTx('readwrite', function (store) { store.put(blob, key); });
  }

  /** Читает Blob из IndexedDB. */
  function idbGetMedia(key) {
    return openMediaDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(MEDIA_STORE_NAME, 'readonly');
        const req = tx.objectStore(MEDIA_STORE_NAME).get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error || new Error('Ошибка чтения медиа')); };
      });
    });
  }

  /** Удаляет Blob из IndexedDB. */
  function idbDeleteMedia(key) {
    return mediaTx('readwrite', function (store) { store.delete(key); });
  }

  /** Возвращает все ключи медиа. */
  function idbMediaKeys() {
    return openMediaDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(MEDIA_STORE_NAME, 'readonly');
        const req = tx.objectStore(MEDIA_STORE_NAME).getAllKeys();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { reject(req.error || new Error('Ошибка чтения ключей')); };
      });
    });
  }

  /** Полностью удаляет базу медиа. */
  function idbDeleteDatabase() {
    return new Promise(function (resolve) {
      let done = false;
      let timer = null;
      const finish = function (value) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };
      const runDelete = function () {
        let req = null;
        try { req = indexedDB.deleteDatabase(MEDIA_DB_NAME); } catch (e) { finish(false); return; }
        // Если базу держит другая вкладка, ждём её закрытия (onversionchange),
        // но не дольше 4 секунд — сброс не должен зависать.
        timer = setTimeout(function () { finish(false); }, 4000);
        req.onsuccess = function () { finish(true); };
        req.onerror = function () { finish(false); };
        req.onblocked = function () { /* ждём onsuccess */ };
      };
      try {
        const prev = dbPromise;
        dbPromise = null;
        if (prev) {
          prev.then(function (db) { try { db.close(); } catch (e) { /* ignore */ } })
            .catch(function () {})
            .then(runDelete, runDelete);
        } else {
          runDelete();
        }
      } catch (e) { finish(false); }
    });
  }

  // ------------------------------------------------------------
  // Медиа: object URL, размеры, удаление
  // ------------------------------------------------------------
  const mediaUrlCache = new Map();

  /** Возвращает object URL для локального медиа local:<uuid>. */
  function mediaObjectURL(uri) {
    if (mediaUrlCache.has(uri)) return mediaUrlCache.get(uri);
    const promise = idbGetMedia(String(uri).slice(6)).then(function (blob) {
      if (!blob) throw new Error('Медиафайл не найден');
      return URL.createObjectURL(blob);
    });
    mediaUrlCache.set(uri, promise);
    promise.catch(function () { mediaUrlCache.delete(uri); });
    return promise;
  }

  /** Забывает object URL и освобождает память. */
  function forgetMedia(uri) {
    const cached = mediaUrlCache.get(uri);
    if (cached) {
      cached.then(function (url) { URL.revokeObjectURL(url); }).catch(function () {});
    }
    mediaUrlCache.delete(uri);
  }

  /** Удаляет локальный Blob и связанный object URL. */
  function deleteLocalMedia(uri) {
    if (!uri || String(uri).indexOf('local:') !== 0) return Promise.resolve(false);
    const key = String(uri).slice(6);
    forgetMedia(uri);
    return idbDeleteMedia(key).then(function () { return true; }).catch(function (e) {
      console.warn('Не удалось удалить медиа:', e);
      return false;
    });
  }

  /** Суммарный размер медиа карточек. */
  function mediaTotalSize(mediaOrCards) {
    const list = Array.isArray(mediaOrCards) ? mediaOrCards : [];
    return list.reduce(function (sum, item) {
      if (item && Array.isArray(item.media)) {
        return sum + item.media.reduce(function (s, m) { return s + (Number(m.size) || 0); }, 0);
      }
      return sum + (Number(item && item.size) || 0);
    }, 0);
  }

  /** Возвращает все локальные ключи, на которые ссылаются карточки. */
  function usedMediaKeys() {
    const used = new Set();
    state.cards.forEach(function (card) {
      (card.media || []).forEach(function (m) {
        if (m && m.source === 'local' && String(m.uri || '').indexOf('local:') === 0) {
          used.add(String(m.uri).slice(6));
        }
      });
    });
    return used;
  }

  /** Удаляет из IndexedDB медиа, на которые не ссылается ни одна карточка. */
  function cleanupUnusedMedia() {
    const used = usedMediaKeys();
    return idbMediaKeys().then(function (keys) {
      const unused = keys.filter(function (key) { return !used.has(key); });
      return unused.reduce(function (chain, key) {
        return chain.then(function (count) {
          return idbDeleteMedia(key).then(function () {
            forgetMedia('local:' + key);
            return count + 1;
          }).catch(function () { return count; });
        });
      }, Promise.resolve(0));
    });
  }

  // ------------------------------------------------------------
  // Движок игры (чистые функции, раздел 4)
  // ------------------------------------------------------------
  const engine = {};

  /** Веса сложностей для выбранной сложности игры. */
  engine.weightsFor = function (selected) {
    return WEIGHTS[selected] || WEIGHTS.easy;
  };

  /**
   * Нормализует веса, исключая сложности без доступных карточек.
   * Возвращает массив {difficulty, weight} с суммой weight = 1.
   */
  engine.normalizedWeights = function (selected, availableDifficulties) {
    const weights = engine.weightsFor(selected);
    const available = DIFFICULTIES.filter(function (d) {
      return (availableDifficulties || []).indexOf(d) !== -1 && weights[d] > 0;
    });
    const total = available.reduce(function (sum, d) { return sum + weights[d]; }, 0);
    if (total <= 0) return [];
    return available.map(function (d) { return { difficulty: d, weight: weights[d] / total }; });
  };

  /** Случайно выбирает сложность по нормализованным весам. */
  engine.pickDifficulty = function (selected, availableDifficulties, rng) {
    const entries = engine.normalizedWeights(selected, availableDifficulties);
    const random = typeof rng === 'function' ? rng() : Math.random();
    if (!entries.length) {
      // Все доступные сложности имеют нулевой вес (например, для «лёгкой»
      // остались только невозможные карточки). Чтобы не блокировать игру,
      // выбираем среди доступных равновероятно.
      const fallback = DIFFICULTIES.filter(function (d) {
        return (availableDifficulties || []).indexOf(d) !== -1;
      });
      if (!fallback.length) return null;
      return fallback[Math.min(fallback.length - 1, Math.floor(random * fallback.length))];
    }
    let acc = 0;
    for (let i = 0; i < entries.length; i++) {
      acc += entries[i].weight;
      if (random < acc) return entries[i].difficulty;
    }
    return entries[entries.length - 1].difficulty;
  };

  /** Пул карточек для выбранного типа в указанных категориях. */
  engine.eligiblePool = function (cards, session, chosenType, categoryIds) {
    const ids = new Set(categoryIds || []);
    const used = new Set(session.usedCardIds || []);
    return (cards || []).filter(function (card) {
      if (!ids.has(card.categoryId)) return false;
      if (card.isArchived) return false;
      if (used.has(card.id)) return false;
      if (card.type === chosenType) return true;
      return card.type === 'universal' && !!session.allowUniversal;
    });
  };

  /** Все категории, не входящие в выбранные (для фолбэка). */
  engine.otherCategoryIds = function (cards, selectedIds) {
    const selected = new Set(selectedIds || []);
    const ids = new Set();
    (cards || []).forEach(function (card) { if (!selected.has(card.categoryId)) ids.add(card.categoryId); });
    return Array.from(ids);
  };

  /** Пул с фолбэком: сначала выбранные категории, затем остальные. */
  engine.poolForDraw = function (cards, session, chosenType) {
    const primary = engine.eligiblePool(cards, session, chosenType, session.categoryIds);
    if (primary.length) return { cards: primary, fallback: false };
    const others = engine.otherCategoryIds(cards, session.categoryIds);
    const fallback = engine.eligiblePool(cards, session, chosenType, others);
    return { cards: fallback, fallback: true };
  };

  /** Есть ли хотя бы одна доступная карточка для типа (с фолбэком). */
  engine.hasAvailable = function (cards, session, chosenType) {
    return engine.poolForDraw(cards, session, chosenType).cards.length > 0;
  };

  /**
   * Выдаёт случайную карточку с учётом весов сложности и фолбэка.
   * Добавляет id карточки в usedCardIds и возвращает {card, fallback} или null.
   */
  engine.drawCard = function (cards, session, chosenType, rng) {
    const pool = engine.poolForDraw(cards, session, chosenType);
    if (!pool.cards.length) return null;
    const grouped = {};
    pool.cards.forEach(function (card) {
      if (!grouped[card.difficulty]) grouped[card.difficulty] = [];
      grouped[card.difficulty].push(card);
    });
    const difficulty = engine.pickDifficulty(session.difficulty, Object.keys(grouped), rng);
    if (!difficulty) return null;
    const list = grouped[difficulty];
    const random = typeof rng === 'function' ? rng() : Math.random();
    const card = list[Math.min(list.length - 1, Math.floor(random * list.length))];
    if (!card) return null;
    if (!Array.isArray(session.usedCardIds)) session.usedCardIds = [];
    session.usedCardIds.push(card.id);
    return { card: card, fallback: pool.fallback };
  };

  /** Последний ход сессии. */
  engine.lastTurn = function (session) {
    const turns = session && Array.isArray(session.turns) ? session.turns : [];
    return turns.length ? turns[turns.length - 1] : null;
  };

  /** Последний ход конкретного игрока. */
  engine.lastTurnForPlayer = function (session, playerId) {
    const turns = session && Array.isArray(session.turns) ? session.turns : [];
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].playerId === playerId) return turns[i];
    }
    return null;
  };

  /** Причина блокировки «Правды» правилами или пустая строка. */
  engine.truthBlockReason = function (session, playerId) {
    const rules = (session && session.rules) || {};
    const globalLast = engine.lastTurn(session);
    if (rules.global && globalLast && globalLast.chosenType === 'truth') {
      return 'По правилу: нельзя выбирать «Правду» два хода подряд.';
    }
    const playerLast = engine.lastTurnForPlayer(session, playerId);
    if (rules.player && playerLast && playerLast.chosenType === 'truth') {
      return 'По правилу: игрок не может выбирать «Правду» два своих хода подряд.';
    }
    return '';
  };

  /** Можно ли игроку выбрать тип: учитывает правила и наличие карточек. */
  engine.canChooseType = function (cards, session, playerId, chosenType) {
    if (chosenType === 'truth') {
      const reason = engine.truthBlockReason(session, playerId);
      if (reason) return { allowed: false, reason: reason };
    }
    if (!engine.hasAvailable(cards, session, chosenType)) {
      return { allowed: false, reason: chosenType === 'truth' ? 'Нет доступных карточек для правды.' : 'Нет доступных карточек для действия.' };
    }
    return { allowed: true, reason: '' };
  };

  /** Тупик: у текущего игрока нет ни одного законного выбора. */
  engine.isDeadlocked = function (cards, session, playerId) {
    const truth = engine.canChooseType(cards, session, playerId, 'truth');
    const action = engine.canChooseType(cards, session, playerId, 'action');
    return !truth.allowed && !action.allowed;
  };

  /** Очки за фактическую сложность и результат. */
  engine.computeDelta = function (session, difficulty, completed) {
    const points = Number(session && session.points && session.points[difficulty]) || 0;
    return completed ? points : -points;
  };

  /**
   * Применяет результат текущей карточки: очки, статистика, ход, переход
   * к следующему игроку. Возвращает {turn, delta, card} или null.
   */
  engine.resolveCurrentCard = function (session, cards, completed) {
    const card = (cards || []).find(function (c) { return c.id === session.currentCardId; });
    if (!card) return null;
    const player = session.players[session.currentIdx];
    if (!player) return null;
    const delta = engine.computeDelta(session, card.difficulty, !!completed);
    player.score = (Number(player.score) || 0) + delta;
    if (completed) player.completed = (Number(player.completed) || 0) + 1;
    else player.failed = (Number(player.failed) || 0) + 1;
    player.lastType = session.currentChosenType;
    const turn = {
      playerId: player.id,
      playerName: player.name,
      cardId: card.id,
      cardText: card.text,
      chosenType: session.currentChosenType,
      difficulty: card.difficulty,
      points: delta,
      completed: !!completed,
      iteration: session.iteration
    };
    if (!Array.isArray(session.turns)) session.turns = [];
    session.turns.push(turn);
    session.lastGlobalType = session.currentChosenType;
    session.currentIdx = (session.currentIdx + 1) % session.players.length;
    session.currentCardId = null;
    session.currentChosenType = null;
    return { turn: turn, delta: delta, card: card };
  };

  /** Сбрасывает колоду и увеличивает номер итерации. */
  engine.restartDeck = function (session) {
    session.iteration = (Number(session.iteration) || 1) + 1;
    session.usedCardIds = [];
    session.currentCardId = null;
    session.currentChosenType = null;
    return session;
  };

  /** Создаёт новую активную сессию. */
  engine.createSession = function (config) {
    return {
      id: utils.uid(),
      status: 'active',
      categoryIds: (config.categoryIds || []).slice(),
      difficulty: utils.isDifficulty(config.difficulty) ? config.difficulty : 'easy',
      allowUniversal: config.allowUniversal !== false,
      rules: {
        player: !!(config.rules && config.rules.player),
        global: !!(config.rules && config.rules.global)
      },
      points: {
        easy: utils.clampInt(config.points && config.points.easy, 0, 999999, 1),
        medium: utils.clampInt(config.points && config.points.medium, 0, 999999, 2),
        hard: utils.clampInt(config.points && config.points.hard, 0, 999999, 3),
        impossible: utils.clampInt(config.points && config.points.impossible, 0, 999999, 5)
      },
      players: (config.players || []).map(function (p) {
        return {
          id: p.id || utils.uid(),
          name: String(p.name || '').trim(),
          score: 0,
          completed: 0,
          failed: 0,
          lastType: null
        };
      }),
      currentIdx: 0,
      iteration: 1,
      usedCardIds: [],
      lastGlobalType: null,
      currentCardId: null,
      currentChosenType: null,
      turns: []
    };
  };

  /** Статистика игрока по сложностям (выполнено/провалено). */
  engine.difficultyStats = function (session, playerId) {
    const stats = {};
    DIFFICULTIES.forEach(function (d) { stats[d] = { completed: 0, failed: 0 }; });
    (session.turns || []).forEach(function (turn) {
      if (turn.playerId !== playerId || !stats[turn.difficulty]) return;
      if (turn.completed) stats[turn.difficulty].completed++;
      else stats[turn.difficulty].failed++;
    });
    return stats;
  };

  /** Список невыполненных ходов. */
  engine.uncompletedTurns = function (session) {
    return (session.turns || []).filter(function (turn) { return !turn.completed; });
  };

  /**
   * Удаляет категорию с переносом отмеченных карточек в целевую.
   * Возвращает {ok, state, removedCards, movedCount, deletedCount, reason}.
   */
  engine.deleteCategoryWithTransfer = function (sourceState, categoryId, targetId, keepCardIds) {
    const category = sourceState.categories.find(function (c) { return c.id === categoryId; });
    if (!category) return { ok: false, reason: 'Категория не найдена.' };
    if (category.isStock) return { ok: false, reason: 'Стоковую категорию нельзя удалить.' };
    if (!targetId || targetId === categoryId || !sourceState.categories.some(function (c) { return c.id === targetId; })) {
      return { ok: false, reason: 'Выберите другую категорию для переноса.' };
    }
    const keep = new Set(keepCardIds || []);
    const next = utils.clone(sourceState);
    const removedCards = [];
    let movedCount = 0;
    next.cards = next.cards.filter(function (card) {
      if (card.categoryId !== categoryId) return true;
      // Стоковые карточки неприкосновенны: переносим их всегда, даже если
      // пользователь снял отметку (например, после импорта чужого файла).
      if (card.isStock || keep.has(card.id)) {
        card.categoryId = targetId;
        movedCount++;
        return true;
      }
      removedCards.push(card);
      return false;
    });
    next.categories = next.categories.filter(function (c) { return c.id !== categoryId; });
    if (next.activeSession && Array.isArray(next.activeSession.categoryIds)) {
      next.activeSession.categoryIds = next.activeSession.categoryIds.filter(function (id) { return id !== categoryId; });
      if (next.activeSession.currentCardId && removedCards.some(function (c) { return c.id === next.activeSession.currentCardId; })) {
        next.activeSession.currentCardId = null;
        next.activeSession.currentChosenType = null;
      }
    }
    return { ok: true, state: next, removedCards: removedCards, movedCount: movedCount, deletedCount: removedCards.length };
  };

  /** Можно ли редактировать карточку. */
  engine.canEditCard = function (card) { return !!card && !card.isStock; };

  /** Можно ли удалять карточку. */
  engine.canDeleteCard = function (card) { return !!card && !card.isStock; };

  /** Можно ли удалять категорию. */
  engine.canDeleteCategory = function (category) { return !!category && !category.isStock; };

  // ------------------------------------------------------------
  // Экспорт / импорт (раздел 6)
  // ------------------------------------------------------------
  const MIME_EXT = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
    'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/ogg': 'ogv', 'video/quicktime': 'mov',
    'video/x-matroska': 'mkv'
  };

  /** Расширение файла по MIME-типу. */
  function extensionForMime(mime) {
    return MIME_EXT[String(mime || '').toLowerCase()] || 'bin';
  }

  /** Читает файл как текст (совместимо со старыми браузерами). */
  function readFileText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(reader.error || new Error('Ошибка чтения файла')); };
      reader.readAsText(file);
    });
  }

  /** Blob → base64 (без префикса data:). */
  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = function () { reject(reader.error || new Error('Ошибка чтения Blob')); };
      reader.readAsDataURL(blob);
    });
  }

  /** base64 → Blob. */
  function base64ToBlob(base64, mimeType) {
    const clean = String(base64 || '');
    const payload = clean.indexOf(',') >= 0 ? clean.slice(clean.indexOf(',') + 1) : clean;
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
  }

  /** Нормализует настройки из файла импорта. */
  function normalizeImportedSettings(raw) {
    const s = raw || {};
    const points = s.default_points || {};
    const rules = s.default_rules || {};
    return {
      defaultPoints: {
        easy: utils.clampInt(points.easy, 0, 999999, 1),
        medium: utils.clampInt(points.medium, 0, 999999, 2),
        hard: utils.clampInt(points.hard, 0, 999999, 3),
        impossible: utils.clampInt(points.impossible, 0, 999999, 5)
      },
      defaultRules: {
        player: !!rules.player_no_double_truth,
        global: !!rules.no_double_truth_global
      },
      defaultAllowUniversal: s.default_allow_universal !== false
    };
  }

  /**
   * Формирует объект экспорта. Активная сессия не включается.
   * Локальные медиа сериализуются в base64.
   */
  async function exportData() {
    let missing = 0;
    const cards = [];
    // Выключенные категории и их карточки не попадают в экспорт.
    const exportCategories = state.categories.filter(function (c) { return !c.isDisabled; });
    const exportCategoryIds = new Set(exportCategories.map(function (c) { return c.id; }));
    for (const card of state.cards) {
      if (!exportCategoryIds.has(card.categoryId)) continue;
      const media = [];
      for (const m of (card.media || [])) {
        if (m.source === 'link') {
          media.push({
            kind: m.kind === 'video' ? 'video' : 'image',
            source: 'link',
            uri: m.uri,
            name: m.name || '',
            mime_type: m.mimeType || ''
          });
          continue;
        }
        const key = String(m.uri || '').replace(/^local:/, '');
        let blob = null;
        try { blob = await idbGetMedia(key); } catch (e) { blob = null; }
        let data = '';
        if (blob) {
          try { data = await blobToBase64(blob); } catch (e) { missing++; }
        } else {
          missing++;
        }
        const mime = (blob && blob.type) || m.mimeType || '';
        media.push({
          kind: m.kind === 'video' ? 'video' : 'image',
          source: 'local',
          uri: 'media/' + key + '.' + extensionForMime(mime),
          name: m.name || '',
          size: blob ? blob.size : (Number(m.size) || 0),
          mime_type: mime,
          data: data
        });
      }
      cards.push({
        id: card.id,
        category_id: card.categoryId,
        type: card.type,
        difficulty: card.difficulty,
        text: card.text,
        timer_seconds: card.timer == null ? null : card.timer,
        is_stock: !!card.isStock,
        is_archived: !!card.isArchived,
        media: media
      });
    }

    const data = {
      app: 'My Truth or Dare',
      schema_version: SCHEMA_VERSION,
      exported_at: new Date().toISOString(),
      settings: {
        default_points: {
          easy: state.settings.defaultPoints.easy,
          medium: state.settings.defaultPoints.medium,
          hard: state.settings.defaultPoints.hard,
          impossible: state.settings.defaultPoints.impossible
        },
        default_rules: {
          player_no_double_truth: !!state.settings.defaultRules.player,
          no_double_truth_global: !!state.settings.defaultRules.global
        },
        default_allow_universal: !!state.settings.defaultAllowUniversal
      },
      categories: exportCategories.map(function (c) {
        return { id: c.id, name: c.name, is_stock: !!c.isStock };
      }),
      cards: cards,
      companies: state.companies.map(function (c) {
        return {
          id: c.id,
          name: c.name,
          players: c.players.map(function (p, index) {
            return { id: p.id, name: p.name, sort_order: index };
          })
        };
      })
    };
    return { data: data, missing: missing };
  }

  /** Проверяет структуру импортируемого файла. */
  function validateImport(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'Файл не содержит объект данных.' };
    }
    const version = Number(data.schema_version);
    if (!Number.isInteger(version) || version < 0) {
      return { ok: false, error: 'Не указана или некорректна версия schema_version.' };
    }
    if (version > SCHEMA_VERSION) {
      return { ok: false, error: 'Файл создан более новой версией приложения (schema_version ' + version + ').' };
    }
    if (!Array.isArray(data.categories) || !Array.isArray(data.cards) || !Array.isArray(data.companies)) {
      return { ok: false, error: 'В файле отсутствуют обязательные массивы categories/cards/companies.' };
    }
    return { ok: true, version: version };
  }

  /** Приблизительный размер локальных медиа в файле импорта. */
  function importMediaSize(data) {
    let total = 0;
    (data.cards || []).forEach(function (card) {
      (card.media || []).forEach(function (m) {
        if (m && m.source === 'local' && typeof m.data === 'string') {
          total += Math.floor(m.data.length * 0.75);
        } else if (m && m.source === 'local') {
          total += Number(m.size) || 0;
        }
      });
    });
    return total;
  }

  /** Нормализует импортируемую категорию. */
  function normalizeImportedCategory(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' && raw.id ? raw.id : utils.uid();
    const name = String(raw.name || '').trim().slice(0, NAME_MAX);
    if (!name) return null;
    // is_stock из файла игнорируется: стоковость задаётся только data.js.
    // Выключение категории — локальная настройка и при импорте не задаётся.
    return { id: id, name: name, isStock: false, isDisabled: false };
  }

  /** Нормализует импортируемую карточку без медиа. */
  function normalizeImportedCard(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const categoryId = String(raw.category_id || '');
    const text = String(raw.text || '').trim().slice(0, CARD_TEXT_MAX);
    if (!categoryId || !text) return null;
    let timer = null;
    if (raw.timer_seconds != null && raw.timer_seconds !== '') {
      timer = utils.clampInt(raw.timer_seconds, 0, 600, null);
    }
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : utils.uid(),
      categoryId: categoryId,
      type: utils.isType(raw.type) ? raw.type : 'universal',
      difficulty: utils.isDifficulty(raw.difficulty) ? raw.difficulty : 'easy',
      text: text,
      timer: timer,
      isStock: false,
      isArchived: !!raw.is_archived,
      media: []
    };
  }

  /** Нормализует импортируемую компанию. */
  function normalizeImportedCompany(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim().slice(0, NAME_MAX);
    if (!name) return null;
    const players = (Array.isArray(raw.players) ? raw.players : [])
      .filter(function (p) { return p && String(p.name || '').trim(); })
      .map(function (p, index) {
        return {
          id: typeof p.id === 'string' && p.id ? p.id : utils.uid(),
          name: String(p.name).trim().slice(0, PLAYER_NAME_MAX),
          sort: Number.isFinite(Number(p.sort_order)) ? Number(p.sort_order) : index
        };
      })
      .sort(function (a, b) { return a.sort - b.sort; })
      .map(function (p) { return { id: p.id, name: p.name }; });
    if (players.length < 2 || players.length > 12) return null;
    return { id: typeof raw.id === 'string' && raw.id ? raw.id : utils.uid(), name: name, players: players };
  }

  /** Декодирует медиа из импорта и кладёт локальные файлы в IndexedDB. */
  async function normalizeImportedMedia(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = raw.kind === 'video' ? 'video' : 'image';
    const source = raw.source === 'local' ? 'local' : 'link';
    if (source === 'link') {
      const uri = utils.safeHttpUrl(raw.uri);
      if (!uri) return null;
      return {
        kind: utils.guessKindFromUrl(uri) === 'video' ? 'video' : kind,
        source: 'link',
        uri: uri,
        name: String(raw.name || ''),
        size: 0,
        mimeType: String(raw.mime_type || raw.mimeType || '')
      };
    }
    let blob = null;
    if (typeof raw.data === 'string' && raw.data) {
      try { blob = base64ToBlob(raw.data, raw.mime_type || raw.mimeType || 'application/octet-stream'); } catch (e) { blob = null; }
    } else if (String(raw.uri || '').indexOf('local:') === 0) {
      try { blob = await idbGetMedia(String(raw.uri).slice(6)); } catch (e) { blob = null; }
    }
    if (!blob) return null;
    const key = utils.uid();
    try { await idbPutMedia(key, blob); } catch (e) { return null; }
    const mime = blob.type || raw.mime_type || raw.mimeType || '';
    return {
      kind: (raw.kind === 'video' || String(mime).indexOf('video/') === 0) ? 'video' : 'image',
      source: 'local',
      uri: 'local:' + key,
      name: String(raw.name || 'media'),
      size: blob.size,
      mimeType: mime
    };
  }

  /**
   * Импортирует данные в текущее состояние.
   * mode = 'merge' — новые id добавляются, совпадающие пропускаются;
   * mode = 'replace' — совпадающие id перезаписываются.
   */
  async function importData(data, mode) {
    const result = { categories: 0, cards: 0, companies: 0, media: 0, skipped: 0 };
    const maps = stockMaps();
    if (mode === 'replace' && data.settings) {
      state.settings = normalizeImportedSettings(data.settings);
    }

    // Категории
    for (const raw of (data.categories || [])) {
      const cat = normalizeImportedCategory(raw);
      if (!cat) { result.skipped++; continue; }
      // Стоковые категории защищены: импорт не переименовывает их и не меняет защиту.
      if (maps.categories.has(cat.id)) { result.skipped++; continue; }
      const existing = state.categories.find(function (c) { return c.id === cat.id; });
      if (existing) {
        if (mode === 'replace') {
          existing.name = cat.name;
          existing.isStock = false;
          result.categories++;
        } else {
          result.skipped++;
        }
      } else {
        state.categories.push(cat);
        result.categories++;
      }
    }

    // Карточки
    for (const raw of (data.cards || [])) {
      const card = normalizeImportedCard(raw);
      if (!card) { result.skipped++; continue; }
      // Стоковые карточки защищены: импорт не перезаписывает их текст,
      // тип, сложность, таймер, категорию, медиа и флаг isStock.
      if (maps.cards.has(card.id)) { result.skipped++; continue; }
      if (!state.categories.some(function (c) { return c.id === card.categoryId; })) {
        result.skipped++;
        continue;
      }
      const existing = state.cards.find(function (c) { return c.id === card.id; });
      if (existing && mode === 'merge') { result.skipped++; continue; }
      const media = [];
      for (const rawMedia of (raw.media || [])) {
        const m = await normalizeImportedMedia(rawMedia);
        if (m) {
          media.push(m);
          if (m.source === 'local') result.media++;
        }
      }
      card.media = media;
      if (existing) {
        existing.categoryId = card.categoryId;
        existing.type = card.type;
        existing.difficulty = card.difficulty;
        existing.text = card.text;
        existing.timer = card.timer;
        existing.isStock = false;
        existing.isArchived = card.isArchived;
        existing.media = media;
      } else {
        state.cards.push(card);
      }
      result.cards++;
    }

    // Компании
    for (const raw of (data.companies || [])) {
      const company = normalizeImportedCompany(raw);
      if (!company) { result.skipped++; continue; }
      const existing = state.companies.find(function (c) { return c.id === company.id; });
      if (existing) {
        if (mode === 'replace') {
          existing.name = company.name;
          existing.players = company.players;
          result.companies++;
        } else {
          result.skipped++;
        }
      } else {
        state.companies.push(company);
        result.companies++;
      }
    }

    // Финальная страховка: стоковые сущности снова соответствуют data.js.
    ensureStock(state);
    state.activeSession = normalizeActiveSession(state.activeSession, state);
    saveState();
    if (mode === 'replace') {
      try { await cleanupUnusedMedia(); } catch (e) { console.warn('Не удалось очистить старые медиа:', e); }
    }
    return result;
  }

  // ------------------------------------------------------------
  // UI: состояние, модальные окна, тосты, навигация
  // ------------------------------------------------------------
  let currentScreen = 'home';
  let setup = null;
  let editor = null;
  let lastResults = null;
  let currentCategoryId = null;
  let timerHandle = null;
  let iterationDialogOpen = false;
  let activeMediaViewer = null;
  let viewerToken = 0;
  let mediaSetCounter = 0;
  const mediaSets = new Map();
  const openModalClosers = new Set();
  const modalStack = [];
  let modalCount = 0;
  let navToken = 0;

  /** Короткий доступ к document.getElementById. */
  function $(id) { return document.getElementById(id); }

  // ------------------------------------------------------------
  // Иконки: собственные inline-SVG без эмодзи и внешних шрифтов
  // ------------------------------------------------------------
  const ICON_PATHS = {
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    back: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
    arrowRight: '<path d="M4 12h16M14 6l6 6-6 6"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    chevron: '<path d="M9 5l7 7-7 7"/>',
    play: '<path d="M7 4.5l12 7.5-12 7.5z" fill="currentColor" stroke="none"/>',
    decks: '<rect x="7" y="4" width="12" height="16" rx="1.5"/><path d="M4 7v11.5A1.5 1.5 0 0 0 5.5 20H15"/>',
    people: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3.2 2.9-5 5.5-5s4.7 1.8 5.5 5"/><path d="M15.5 5.4a3 3 0 0 1 0 5.2M17.5 14.2c1.6.7 2.7 2.2 3 4.8"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 12h3M11 12h9M4 17h8M16 17h4"/><circle cx="16" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="14" cy="17" r="2"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
    folder: '<path d="M3 7a1 1 0 0 1 1-1h5l2 2.5h9a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
    card: '<rect x="5" y="3.5" width="14" height="17" rx="1.5"/><path d="M9 8.5h6M9 12h6M9 15.5h3.5"/>',
    timer: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M9.5 3h5M12 3v2"/>',
    image: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4 17l5-4.5 3.5 3 3-2.5L20 17"/>',
    edit: '<path d="M4 20h4.5L20 8.5 15.5 4 4 15.5z"/><path d="M13.5 6l4.5 4.5"/>',
    trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>',
    paperclip: '<path d="M20 11.5l-8.2 8.2a4 4 0 0 1-5.7-5.7l8.5-8.5a2.8 2.8 0 0 1 4 4l-8.4 8.4a1.6 1.6 0 0 1-2.3-2.3l7.6-7.6"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7L11.5 6.7"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.4"/>',
    check: '<path d="M4.5 12.5l5 5L19.5 6.5"/>',
    download: '<path d="M12 4v11M7 11l5 5 5-5M4 20h16"/>',
    upload: '<path d="M12 16V5M7 9l5-5 5 5M4 20h16"/>',
    spark: '<path d="M12 3l1.8 6.2L20 11l-6.2 1.8L12 19l-1.8-6.2L4 11l6.2-1.8z"/>',
    flag: '<path d="M5 21V4M5 5h12l-2.5 4L17 13H5"/>',
    chat: '<path d="M4 5h16v11H10l-5 4v-4H4z"/><path d="M8 9h8M8 12h5"/>',
    flame: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2.5-5 .3 1.5 1 2.5 2 3C11.2 8.5 11.5 5.5 12 3z"/>',
    volumeOff: '<path d="M4 9.5v5h3.8l4.7 3.6V5.9L7.8 9.5H4z"/><path d="M15.5 9.5l5 5M20.5 9.5l-5 5"/>',
    volumeOn: '<path d="M4 9.5v5h3.8l4.7 3.6V5.9L7.8 9.5H4z"/><path d="M15.5 9.2a4.4 4.4 0 0 1 0 5.6M18 6.6a8 8 0 0 1 0 10.8"/>'
  };

  /** Возвращает inline-SVG иконку. Декоративная: подпись даёт кнопка/текст. */
  function icon(name, className) {
    return '<svg class="icon' + (className ? ' ' + className : '') + '" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (ICON_PATHS[name] || '') + '</svg>';
  }

  /** Фирменный знак «П/Д»: две наложенные карточки-талона. */
  function brandMarkHTML(extraClass) {
    return '<span class="brand-mark' + (extraClass ? ' ' + extraClass : '') + '" aria-hidden="true">' +
      '<span class="brand-mark__t">П</span><span class="brand-mark__d">Д</span></span>';
  }

  // ------------------------------------------------------------
  // Блокировка прокрутки фона без сдвига макета
  // ------------------------------------------------------------
  let scrollLocks = 0;

  function lockScroll() {
    scrollLocks++;
    if (scrollLocks !== 1) return;
    const body = document.body;
    if (!body || body.classList.contains('scroll-lock')) return;
    // Замеряем ширину полосы прокрутки до блокировки: если браузер не
    // поддерживает scrollbar-gutter, компенсируем её отступом справа.
    const before = window.innerWidth - document.documentElement.clientWidth;
    body.classList.add('scroll-lock');
    const after = window.innerWidth - document.documentElement.clientWidth;
    const compensation = Math.max(0, before - after);
    if (compensation > 0) body.style.setProperty('--scrollbar-comp', compensation + 'px');
  }

  function unlockScroll() {
    scrollLocks = Math.max(0, scrollLocks - 1);
    if (scrollLocks > 0) return;
    resetScrollLock();
  }

  function resetScrollLock() {
    scrollLocks = 0;
    const body = document.body;
    if (!body) return;
    body.classList.remove('scroll-lock');
    body.style.removeProperty('--scrollbar-comp');
  }

  /** Показывает тост. */
  function toast(message, type, duration) {
    const root = $('toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' toast--' + type : '');
    el.textContent = String(message);
    root.appendChild(el);
    const ms = duration || 3000;
    setTimeout(function () {
      el.classList.add('toast--out');
      setTimeout(function () { el.remove(); }, 220);
    }, ms);
  }

  /**
   * Кастомное модальное окно.
   * opts: {title, body, actions:[{label,value,className,onClick}], dismissible, onMount}
   * Возвращает Promise со значением нажатой кнопки (или null).
   */
  function showModal(opts) {
    return new Promise(function (resolve) {
      const options = opts || {};
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      const actions = options.actions || [{ label: 'Закрыть', value: 'close', className: 'btn--primary' }];
      const actionsHTML = actions.map(function (action, index) {
        return '<button type="button" class="btn ' + (action.className || '') + '" data-modal-action="' + index + '">' + utils.esc(action.label) + '</button>';
      }).join('');
      backdrop.innerHTML =
        '<div class="modal" role="dialog" aria-modal="true">' +
          '<div class="modal__head"><h2 class="modal__title">' + utils.esc(options.title || '') + '</h2>' +
            '<button type="button" class="icon-btn" data-modal-close="1" aria-label="Закрыть">' + icon('close') + '</button></div>' +
          '<div class="modal__body">' + (options.body || '') + '</div>' +
          '<div class="modal__actions">' + actionsHTML + '</div>' +
        '</div>';

      let closed = false;
      function close(value) {
        if (closed) return;
        closed = true;
        openModalClosers.delete(close);
        const stackIndex = modalStack.indexOf(close);
        if (stackIndex >= 0) modalStack.splice(stackIndex, 1);
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        modalCount = Math.max(0, modalCount - 1);
        if (!modalCount) document.body.classList.remove('modal-open');
        unlockScroll();
        resolve(value);
      }
      function onKey(e) {
        // Escape закрывает только верхнее окно, а не всю стопку модалок.
        if (e.key !== 'Escape' || options.dismissible === false) return;
        if (modalStack[modalStack.length - 1] !== close) return;
        e.preventDefault();
        close(null);
      }

      const closeButton = backdrop.querySelector('[data-modal-close]');
      if (closeButton) {
        if (options.dismissible === false) closeButton.remove();
        else closeButton.addEventListener('click', function () { close(null); });
      }
      if (options.dismissible !== false) {
        backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(null); });
        document.addEventListener('keydown', onKey);
      }

      Array.prototype.forEach.call(backdrop.querySelectorAll('[data-modal-action]'), function (btn) {
        btn.addEventListener('click', async function () {
          const action = actions[Number(btn.dataset.modalAction)];
          if (!action) return;
          btn.disabled = true;
          try {
            const result = action.onClick ? await action.onClick(backdrop, close) : undefined;
            if (result === false || result === 'manual') { btn.disabled = false; return; }
            close(action.value);
          } catch (err) {
            console.error(err);
            btn.disabled = false;
            toast('Произошла ошибка. Попробуйте ещё раз.', 'error');
          }
        });
      });

      modalCount++;
      modalStack.push(close);
      document.body.classList.add('modal-open');
      lockScroll();
      openModalClosers.add(close);
      $('modal-root').appendChild(backdrop);
      const focusable = backdrop.querySelector('input, textarea, select, [autofocus]');
      if (focusable) setTimeout(function () { try { focusable.focus(); } catch (e) { /* ignore */ } }, 60);
      if (options.onMount) options.onMount(backdrop, close);
    });
  }

  /** Принудительно закрывает все оверлеи (используется тестовым раннером). */
  function resetOverlays() {
    Array.from(openModalClosers).forEach(function (closeFn) {
      try { closeFn(null); } catch (e) { /* ignore */ }
    });
    openModalClosers.clear();
    if (activeMediaViewer) closeMediaViewer();
    Array.prototype.forEach.call(document.querySelectorAll('.modal-backdrop'), function (el) { el.remove(); });
    modalStack.length = 0;
    modalCount = 0;
    resetScrollLock();
    document.body.classList.remove('modal-open', 'viewer-open');
  }

  /** Диалог подтверждения. */
  async function confirmDialog(title, message, confirmLabel, danger) {
    const result = await showModal({
      title: title,
      body: '<p>' + message + '</p>',
      actions: [
        { label: 'Отмена', value: 'cancel', className: 'btn--ghost' },
        { label: confirmLabel || 'Подтвердить', value: 'ok', className: danger ? 'btn--danger' : 'btn--primary' }
      ]
    });
    return result === 'ok';
  }

  /** Верхняя панель экрана. */
  function topbarHTML(opts) {
    const o = opts || {};
    const actions = (o.actions || []).map(function (action) {
      return '<button type="button" class="icon-btn ' + (action.className || '') + '" data-action="' + action.action + '" aria-label="' + utils.esc(action.label || '') + '" title="' + utils.esc(action.label || '') + '">' + (action.icon || '') + '</button>';
    }).join('');
    return '<div class="topbar">' +
      (o.back ? '<button type="button" class="icon-btn" data-action="' + o.back.action + '" aria-label="Назад">' + icon('back') + '</button>' : '') +
      '<div class="topbar__title"><h1>' + utils.esc(o.title || '') + '</h1>' +
        (o.sub ? '<div class="topbar__sub">' + utils.esc(o.sub) + '</div>' : '') + '</div>' +
      actions + '</div>';
  }

  /** Бейдж типа карточки. */
  function typeBadgeHTML(type) {
    const cls = type === 'truth' ? 'badge--truth' : type === 'action' ? 'badge--action' : 'badge--universal';
    return '<span class="badge ' + cls + '">' + utils.esc(TYPE_LABELS[type] || type) + '</span>';
  }

  /** Бейдж сложности. */
  function diffBadgeHTML(difficulty) {
    return '<span class="badge badge--' + difficulty + '">' + utils.esc(DIFF_LABELS[difficulty] || difficulty) + '</span>';
  }

  /** Бейдж категории. */
  function categoryBadgeHTML(categoryId) {
    const cat = state.categories.find(function (c) { return c.id === categoryId; });
    return '<span class="badge">' + utils.esc(cat ? cat.name : 'Без категории') + '</span>';
  }

  /** Полоса игроков с очками. */
  function playersBarHTML(session) {
    return '<div class="players-bar">' + session.players.map(function (p, index) {
      const score = Number(p.score) || 0;
      return '<div class="player-chip' + (index === session.currentIdx ? ' player-chip--active' : '') + '">' +
        '<span class="player-chip__name">' + utils.esc(p.name) + '</span>' +
        '<span class="player-chip__score' + (score < 0 ? ' player-chip__score--neg' : '') + '">' + utils.esc(utils.signed(score)) + '</span>' +
        '</div>';
    }).join('') + '</div>';
  }

  /** Переключает экран. */
  function showScreen(name) {
    currentScreen = name;
    Array.prototype.forEach.call(document.querySelectorAll('.screen'), function (screen) {
      screen.hidden = screen.dataset.screen !== name;
    });
    if (name !== 'game') stopCardTimer();
    if (activeMediaViewer) closeMediaViewer();
    window.scrollTo(0, 0);
  }

  /** Рендерит и показывает экран. */
  function go(name) {
    const token = ++navToken;
    renderScreen(name);
    if (token !== navToken) return;
    showScreen(name);
  }

  /** Диспетчер рендера экранов. */
  function renderScreen(name) {
    switch (name) {
      case 'home': renderHome(); break;
      case 'setup1': renderSetup1(); break;
      case 'setup2': renderSetup2(); break;
      case 'game': renderGame(); break;
      case 'results': renderResults(); break;
      case 'categories': renderCategories(); break;
      case 'category': renderCategory(); break;
      case 'editor': renderEditor(); break;
      case 'companies': renderCompanies(); break;
      case 'settings': renderSettings(); break;
      default: renderHome(); break;
    }
  }

  /** Прячет splash-экран. */
  function hideSplash() {
    const splash = $('splash');
    if (splash) splash.classList.add('splash--hide');
  }

  // ------------------------------------------------------------
  // Главная и настройка игры
  // ------------------------------------------------------------
  function hasActiveSession() {
    return !!(state.activeSession && state.activeSession.status === 'active');
  }

  /** Главный экран. */
  function renderHome() {
    const categories = state.categories.length;
    const cards = state.cards.length;
    const companies = state.companies.length;
    const active = hasActiveSession();
    const activeSession = active ? state.activeSession : null;
    const player = activeSession && activeSession.players[activeSession.currentIdx];
    const playSub = active
      ? 'Продолжить: ' + (player ? player.name : 'игра') + ' · круг ' + activeSession.iteration
      : 'Новая игра: категории, игроки, правила';
    $('screen-home').innerHTML =
      '<header class="home-hero">' +
        '<div class="home-hero__kicker">' + brandMarkHTML() + '<span>Игра для компании</span></div>' +
        '<h1 class="home-hero__title">My Truth<br><span>or Dare</span></h1>' +
        '<p class="home-hero__lead">Правда или действие: свои категории, карточки и медиа.</p>' +
        '<div class="home-hero__meta"><span>Правда</span><span>Действие</span><span>Свои карточки</span></div>' +
      '</header>' +
      '<nav class="menu-grid" aria-label="Главное меню">' +
        '<button type="button" class="menu-tile menu-tile--play" data-action="home-play">' +
          '<span class="menu-tile__num">01</span>' +
          '<span class="menu-tile__icon">' + icon(active ? 'play' : 'decks') + '</span>' +
          '<span class="menu-tile__body"><span class="menu-tile__title">' + (active ? 'Продолжить игру' : 'Играть') + '</span>' +
          '<span class="menu-tile__sub">' + utils.esc(playSub) + '</span></span>' +
          '<span class="menu-tile__arrow">' + icon('chevron') + '</span>' +
        '</button>' +
        '<button type="button" class="menu-tile" data-action="nav-categories">' +
          '<span class="menu-tile__num">02</span>' +
          '<span class="menu-tile__icon">' + icon('decks') + '</span>' +
          '<span class="menu-tile__body"><span class="menu-tile__title">Категории</span>' +
          '<span class="menu-tile__sub">' + categories + ' ' + utils.plural(categories, 'категория', 'категории', 'категорий') + ' · ' + cards + ' ' + utils.plural(cards, 'карточка', 'карточки', 'карточек') + '</span></span>' +
          '<span class="menu-tile__arrow">' + icon('chevron') + '</span>' +
        '</button>' +
        '<button type="button" class="menu-tile" data-action="nav-companies">' +
          '<span class="menu-tile__num">03</span>' +
          '<span class="menu-tile__icon">' + icon('people') + '</span>' +
          '<span class="menu-tile__body"><span class="menu-tile__title">Компании</span>' +
          '<span class="menu-tile__sub">' + companies + ' ' + utils.plural(companies, 'компания', 'компании', 'компаний') + '</span></span>' +
          '<span class="menu-tile__arrow">' + icon('chevron') + '</span>' +
        '</button>' +
        '<button type="button" class="menu-tile" data-action="nav-settings">' +
          '<span class="menu-tile__num">04</span>' +
          '<span class="menu-tile__icon">' + icon('sliders') + '</span>' +
          '<span class="menu-tile__body"><span class="menu-tile__title">Настройки</span>' +
          '<span class="menu-tile__sub">Правила, очки, экспорт и импорт</span></span>' +
          '<span class="menu-tile__arrow">' + icon('chevron') + '</span>' +
        '</button>' +
      '</nav>' +
      '<div class="home-footer"><span>My Truth or Dare</span><span>версия ' + APP_VERSION + '</span></div>';
  }

  /** Инициализирует настройку новой игры. */
  function startSetup() {
    setup = {
      categoryIds: [],
      companyId: null,
      players: [
        { id: utils.uid(), name: '' },
        { id: utils.uid(), name: '' }
      ],
      difficulty: 'easy',
      rules: {
        player: !!state.settings.defaultRules.player,
        global: !!state.settings.defaultRules.global
      },
      allowUniversal: !!state.settings.defaultAllowUniversal,
      points: utils.clone(state.settings.defaultPoints)
    };
    go('setup1');
  }

  /** Количество доступных карточек в категориях с учётом универсальных. */
  function availableCardCount(categoryIds, allowUniversal) {
    const ids = new Set(categoryIds || []);
    const enabled = new Set(enabledCategories().map(function (c) { return c.id; }));
    return state.cards.filter(function (card) {
      if (!ids.has(card.categoryId) || !enabled.has(card.categoryId) || card.isArchived) return false;
      if (card.type === 'truth' || card.type === 'action') return true;
      return card.type === 'universal' && !!allowUniversal;
    }).length;
  }

  /** Шаг 1: выбор категорий. */
  function renderSetup1() {
    if (!setup) { startSetup(); return; }
    const cats = enabledCategories();
    const enabledIds = new Set(cats.map(function (c) { return c.id; }));
    setup.categoryIds = setup.categoryIds.filter(function (id) { return enabledIds.has(id); });
    const selected = new Set(setup.categoryIds);
    const rows = cats.map(function (cat) {
      const total = state.cards.filter(function (c) { return c.categoryId === cat.id; }).length;
      const active = state.cards.filter(function (c) { return c.categoryId === cat.id && !c.isArchived; }).length;
      const isOn = selected.has(cat.id);
      return '<button type="button" class="select-card' + (isOn ? ' select-card--on' : '') + '" data-action="setup-toggle-category" data-id="' + utils.esc(cat.id) + '" aria-pressed="' + (isOn ? 'true' : 'false') + '">' +
        '<span class="select-card__check">' + icon('check') + '</span>' +
        '<span class="select-card__body"><span class="select-card__name">' + utils.esc(cat.name) + '</span>' +
        '<span class="select-card__meta">' + active + ' доступно · ' + total + ' всего' + (cat.isStock ? ' · стоковая' : '') + '</span></span>' +
        '</button>';
    }).join('');
    const emptyText = state.categories.length
      ? 'Все категории выключены. Включите нужные в разделе «Категории».'
      : 'Категорий пока нет. Создайте их в разделе «Категории».';

    $('screen-setup1').innerHTML =
      topbarHTML({ title: 'Новая игра', sub: 'Шаг 1 из 2 · категории', back: { action: 'nav-home' } }) +
      '<div class="stepper"><span class="stepper__dot stepper__dot--on"></span><span class="stepper__dot"></span></div>' +
      '<div class="stack">' +
        '<div class="section-title"><span>Выберите категории</span><span id="setup1-counter">' + setup.categoryIds.length + ' выбрано</span></div>' +
        (rows ? '<div class="select-list">' + rows + '</div>' : '<div class="empty"><span class="empty__icon">' + icon('decks') + '</span>' + emptyText + '</div>') +
        '<p class="form-hint">Карточки выбранных категорий попадут в общую колоду.</p>' +
        '<button type="button" class="btn btn--primary btn--block" id="setup1-next" data-action="setup-next"' + (setup.categoryIds.length ? '' : ' disabled') + '>Далее</button>' +
      '</div>';
  }

  /** Синхронизирует поля шага 2 в объект setup. */
  function syncSetup2FromDOM() {
    if (!setup || currentScreen !== 'setup2') return;
    Array.prototype.forEach.call(document.querySelectorAll('[data-role="player-name"]'), function (input) {
      const index = Number(input.dataset.index);
      if (setup.players[index]) setup.players[index].name = input.value;
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-point]'), function (input) {
      const value = utils.clampInt(input.value, 0, 999999, 0);
      setup.points[input.dataset.point] = value;
      // Приводим поле к сохранённому значению, чтобы в нём не осталось «сырого» ввода.
      if (String(input.value) !== String(value)) input.value = String(value);
    });
  }

  /** Проверка готовности к старту. */
  function setupValidation() {
    if (!setup) return { ok: false, reason: 'Настройка не инициализирована.' };
    if (!setup.categoryIds.length) return { ok: false, reason: 'Выберите хотя бы одну категорию.' };
    if (setup.players.length < 2 || setup.players.length > 12) return { ok: false, reason: 'В компании должно быть от 2 до 12 игроков.' };
    if (setup.players.some(function (p) { return !String(p.name || '').trim(); })) return { ok: false, reason: 'Введите имена всех игроков.' };
    if (!availableCardCount(setup.categoryIds, setup.allowUniversal)) return { ok: false, reason: 'В выбранных категориях нет доступных карточек.' };
    return { ok: true, reason: '' };
  }

  /** Обновляет кнопку «Старт» без перерисовки. */
  function updateStartState() {
    const btn = $('setup-start');
    const hint = $('setup-start-hint');
    if (!btn || !hint) return;
    const check = setupValidation();
    btn.disabled = !check.ok;
    if (check.ok) {
      const count = availableCardCount(setup.categoryIds, setup.allowUniversal);
      hint.textContent = 'Готово: ' + setup.players.length + ' ' + utils.plural(setup.players.length, 'игрок', 'игрока', 'игроков') + ' · ' + count + ' ' + utils.plural(count, 'карточка', 'карточки', 'карточек') + ' в колоде';
      hint.className = 'form-hint';
    } else {
      hint.textContent = check.reason;
      hint.className = 'form-hint';
    }
  }

  /** Шаг 2: компания, игроки, сложность, правила, очки. */
  function renderSetup2() {
    if (!setup) { startSetup(); return; }
    if (setup.companyId && !state.companies.some(function (c) { return c.id === setup.companyId; })) {
      setup.companyId = null;
    }
    const companyOptions = '<option value="">— Новая компания —</option>' + state.companies.map(function (company) {
      return '<option value="' + utils.esc(company.id) + '"' + (setup.companyId === company.id ? ' selected' : '') + '>' + utils.esc(company.name) + '</option>';
    }).join('');

    const players = setup.players.map(function (player, index) {
      return '<div class="player-row">' +
        '<span class="player-row__num">' + (index + 1) + '</span>' +
        '<input class="input" data-role="player-name" data-index="' + index + '" value="' + utils.esc(player.name) + '" placeholder="Имя игрока" maxlength="40" autocomplete="off">' +
        '<button type="button" class="icon-btn" data-action="player-up" data-index="' + index + '" aria-label="Выше" title="Выше"' + (index === 0 ? ' disabled' : '') + '>' + icon('arrowUp') + '</button>' +
        '<button type="button" class="icon-btn" data-action="player-down" data-index="' + index + '" aria-label="Ниже" title="Ниже"' + (index === setup.players.length - 1 ? ' disabled' : '') + '>' + icon('arrowDown') + '</button>' +
        '<button type="button" class="icon-btn icon-btn--danger" data-action="player-remove" data-index="' + index + '" aria-label="Удалить"' + (setup.players.length <= 2 ? ' disabled' : '') + '>' + icon('close') + '</button>' +
        '</div>';
    }).join('');

    const diffButtons = DIFFICULTIES.map(function (difficulty) {
      const weights = DIFFICULTIES.map(function (d) { return WEIGHTS[difficulty][d] + '%'; }).join(' / ');
      return '<button type="button" class="diff-btn' + (setup.difficulty === difficulty ? ' diff-btn--on' : '') + '" data-action="setup-difficulty" data-value="' + difficulty + '">' +
        '<div class="diff-btn__name">' + utils.esc(DIFF_LABELS[difficulty]) + '</div>' +
        '<div class="diff-btn__weights">' + weights + '</div>' +
        '</button>';
    }).join('');

    const points = DIFFICULTIES.map(function (difficulty) {
      return '<div class="field"><label for="point-' + difficulty + '">' + utils.esc(DIFF_LABELS[difficulty]) + '</label>' +
        '<input class="input" id="point-' + difficulty + '" type="number" inputmode="numeric" min="0" max="999999" step="1" data-point="' + difficulty + '" value="' + setup.points[difficulty] + '"></div>';
    }).join('');

    $('screen-setup2').innerHTML =
      topbarHTML({ title: 'Новая игра', sub: 'Шаг 2 из 2 · компания и правила', back: { action: 'setup-back' } }) +
      '<div class="stepper"><span class="stepper__dot stepper__dot--on"></span><span class="stepper__dot stepper__dot--on"></span></div>' +
      '<div class="stack stack--lg">' +
        '<div class="card stack">' +
          '<div class="field"><label for="setup-company">Компания</label><select class="select" id="setup-company" data-role="setup-company">' + companyOptions + '</select></div>' +
          '<div class="section-title"><span>Игроки (' + setup.players.length + ' из 12)</span><button type="button" class="btn btn--sm btn--ghost" data-action="player-add"' + (setup.players.length >= 12 ? ' disabled' : '') + '>+ Добавить</button></div>' +
          '<div class="player-list">' + players + '</div>' +
          '<p class="form-hint">Состав и порядок хода действуют только в этой игре и не меняют сохранённые компании.</p>' +
        '</div>' +
        '<div class="stack">' +
          '<div class="section-title"><span>Сложность игры</span></div>' +
          '<div class="diff-grid">' + diffButtons + '</div>' +
          '<div class="diff-legend">Числа под кнопками — вероятность каждой сложности в процентах.</div>' +
        '</div>' +
        '<div class="stack">' +
          '<div class="section-title"><span>Правила</span></div>' +
          '<label class="switch-row"><span class="switch-row__text"><span class="switch-row__title">Игрок не может выбирать «Правду» два своих хода подряд</span></span>' +
            '<span class="switch"><input type="checkbox" data-role="setup-rule" data-rule="player"' + (setup.rules.player ? ' checked' : '') + '><span class="switch__track"></span></span></label>' +
          '<label class="switch-row"><span class="switch-row__text"><span class="switch-row__title">В игре нельзя выбирать «Правду» два хода подряд</span></span>' +
            '<span class="switch"><input type="checkbox" data-role="setup-rule" data-rule="global"' + (setup.rules.global ? ' checked' : '') + '><span class="switch__track"></span></span></label>' +
          '<label class="switch-row"><span class="switch-row__text"><span class="switch-row__title">Разрешать универсальные карточки</span>' +
            '<span class="switch-row__sub">Могут выпасть при выборе «Правды» или «Действия»</span></span>' +
            '<span class="switch"><input type="checkbox" data-role="setup-universal"' + (setup.allowUniversal ? ' checked' : '') + '><span class="switch__track"></span></span></label>' +
        '</div>' +
        '<div class="stack">' +
          '<div class="section-title"><span>Очки за сложность</span></div>' +
          '<div class="form-grid form-grid--4">' + points + '</div>' +
        '</div>' +
        '<div class="stack stack--sm">' +
          '<button type="button" class="btn btn--primary btn--block" id="setup-start" data-action="start-game">Старт</button>' +
          '<p class="form-hint center" id="setup-start-hint"></p>' +
        '</div>' +
      '</div>';
    updateStartState();
  }

  /** Создаёт сессию и запускает игру. */
  async function startGame() {
    syncSetup2FromDOM();
    const check = setupValidation();
    if (!check.ok) { toast(check.reason, 'warning'); updateStartState(); return; }
    if (hasActiveSession()) {
      const ok = await confirmDialog('Начать новую игру?', 'Текущая активная игра будет завершена без сохранения результатов.', 'Начать новую', true);
      if (!ok) return;
      state.activeSession = null;
      lastResults = null;
      saveState();
    }
    const players = setup.players.map(function (p) {
      return { id: p.id || utils.uid(), name: String(p.name).trim() };
    });
    const categoryIds = setup.categoryIds.filter(function (id) {
      return state.categories.some(function (c) { return c.id === id && !c.isDisabled; });
    });
    state.activeSession = engine.createSession({
      categoryIds: categoryIds,
      difficulty: setup.difficulty,
      allowUniversal: setup.allowUniversal,
      rules: setup.rules,
      points: setup.points,
      players: players
    });
    lastResults = null;
    saveState();
    go('game');
  }

  // ------------------------------------------------------------
  // Игровой экран
  // ------------------------------------------------------------
  /** Рендерит игровой экран: выбор или карточка. */
  function renderGame() {
    const session = state.activeSession;
    if (!session || session.status !== 'active') { go('home'); return; }
    if (syncActiveSessionWithCategories()) saveState();
    if (session.currentCardId) {
      const card = state.cards.find(function (c) { return c.id === session.currentCardId; });
      if (!card) {
        session.currentCardId = null;
        session.currentChosenType = null;
        saveState();
      }
    }
    if (session.currentCardId) renderCardState(session);
    else renderChoiceState(session);
  }

  /** Состояние выбора «Правда/Действие». */
  function renderChoiceState(session) {
    const player = session.players[session.currentIdx];
    if (!player) {
      session.currentIdx = 0;
      saveState();
      renderChoiceState(session);
      return;
    }
    const pool = enabledCards();
    const truth = engine.canChooseType(pool, session, player.id, 'truth');
    const action = engine.canChooseType(pool, session, player.id, 'action');

    $('screen-game').innerHTML =
      '<div class="game-top">' +
        '<div class="game-iteration">Круг ' + session.iteration + '</div>' +
        '<div class="grow"></div>' +
        '<button type="button" class="btn btn--sm btn--ghost" data-action="finish-game">Закончить</button>' +
      '</div>' +
      '<div class="game-turn"><div class="game-turn__label">Ход игрока</div><div class="game-turn__name">' + utils.esc(player.name) + '</div></div>' +
      playersBarHTML(session) +
      '<div class="game-choices">' +
        '<div class="choice-block">' +
          '<button type="button" class="btn btn--game btn--truth" data-action="choose-truth"' + (truth.allowed ? '' : ' disabled') + '>' +
            '<span class="btn__icon">' + icon('chat') + '</span><span class="btn__label">Правда</span>' +
          '</button>' +
          (truth.allowed ? '' : '<div class="choice-block__hint choice-block__hint--warn">' + utils.esc(truth.reason) + '</div>') +
        '</div>' +
        '<div class="choice-block">' +
          '<button type="button" class="btn btn--game btn--action" data-action="choose-action"' + (action.allowed ? '' : ' disabled') + '>' +
            '<span class="btn__icon">' + icon('flame') + '</span><span class="btn__label">Действие</span>' +
          '</button>' +
          (action.allowed ? '' : '<div class="choice-block__hint choice-block__hint--warn">' + utils.esc(action.reason) + '</div>') +
        '</div>' +
      '</div>';

    queueDeadlockCheck(session);
  }

  /** Показывает диалог завершения круга, если ходов не осталось. */
  function queueDeadlockCheck(session) {
    if (iterationDialogOpen) return;
    const player = session.players[session.currentIdx];
    if (!player || !engine.isDeadlocked(enabledCards(), session, player.id)) return;
    iterationDialogOpen = true;
    setTimeout(function () {
      if (!state.activeSession || state.activeSession.id !== session.id || currentScreen !== 'game' || document.querySelector('.modal-backdrop')) {
        iterationDialogOpen = false;
        return;
      }
      openIterationDialog();
    }, 180);
  }

  /** Диалог «Колода закончилась». */
  async function openIterationDialog() {
    const session = state.activeSession;
    if (!session) { iterationDialogOpen = false; return; }
    const choice = await showModal({
      title: 'Колода закончилась',
      dismissible: false,
      body: '<p>В колоде не осталось доступных карточек для «Правды» и «Действия».</p>' +
        '<p>Перемешайте колоду, чтобы начать новый круг, или завершите игру.</p>',
      actions: [
        { label: 'Закончить игру', value: 'end', className: 'btn--ghost' },
        { label: 'Перемешать и продолжить', value: 'repeat', className: 'btn--primary' }
      ]
    });
    iterationDialogOpen = false;
    if (choice === 'repeat') {
      engine.restartDeck(session);
      saveState();
      toast('Колода перемешана. Круг ' + session.iteration, 'success');
      renderGame();
    } else if (choice === 'end') {
      finishSession();
    } else {
      renderGame();
    }
  }

  /** Состояние показанной карточки. */
  function renderCardState(session) {
    const card = state.cards.find(function (c) { return c.id === session.currentCardId; });
    if (!card) { renderGame(); return; }
    const player = session.players[session.currentIdx];
    const points = Number(session.points[card.difficulty]) || 0;
    const donePoints = points > 0 ? '+' + points : '0';
    const failPoints = points > 0 ? '−' + points : '0';
    const chosenType = session.currentChosenType === 'action' ? 'action' : 'truth';
    const mediaHTML = gameInlineMediaHTML(card.media || []);
    const timerHTML = (card.timer != null && Number(card.timer) > 0)
      ? '<div class="game-card__timer"><div class="timer" id="card-timer"><div><div class="timer__value">' + Number(card.timer) + '</div><div class="timer__label">секунд</div></div></div></div>'
      : '';

    $('screen-game').innerHTML =
      '<div class="game-top">' +
        '<div class="game-iteration">Круг ' + session.iteration + '</div>' +
        '<div class="grow"></div>' +
        '<button type="button" class="btn btn--sm btn--ghost" data-action="finish-game">Закончить</button>' +
      '</div>' +
      '<div class="game-turn"><div class="game-turn__label">Выполняет</div><div class="game-turn__name">' + utils.esc(player ? player.name : '') + '</div></div>' +
      playersBarHTML(session) +
      '<div class="game-card">' +
        '<div class="game-card__badges">' +
          typeBadgeHTML(chosenType) +
          (card.type === 'universal' ? '<span class="badge badge--universal">Универсальная</span>' : '') +
          diffBadgeHTML(card.difficulty) +
          categoryBadgeHTML(card.categoryId) +
        '</div>' +
        '<div class="game-card__text">' + utils.esc(card.text) + '</div>' +
        timerHTML +
        mediaHTML +
        '<div class="game-resolve">' +
          '<button type="button" class="btn btn--success btn--resolve" data-action="resolve-done">Выполнил (' + donePoints + ')</button>' +
          '<button type="button" class="btn btn--danger btn--resolve" data-action="resolve-fail">Не выполнил (' + failPoints + ')</button>' +
        '</div>' +
      '</div>';

    hydrateGameMedia($('screen-game'));
    if (card.timer != null && Number(card.timer) > 0) startCardTimer(Number(card.timer));
  }

  /** Запускает таймер карточки. */
  function startCardTimer(seconds) {
    stopCardTimer();
    const el = $('card-timer');
    if (!el) return;
    let remaining = Math.max(0, Math.floor(seconds));
    const valueEl = el.querySelector('.timer__value');
    function paint() {
      if (valueEl) valueEl.textContent = String(remaining);
      el.classList.toggle('timer--warn', remaining > 0 && remaining <= 10);
      el.classList.toggle('timer--done', remaining <= 0);
    }
    paint();
    timerHandle = setInterval(function () {
      remaining -= 1;
      if (remaining <= 0) {
        remaining = 0;
        paint();
        stopCardTimer();
        try {
          const active = !navigator.userActivation || navigator.userActivation.hasBeenActive;
          if (navigator.vibrate && active) navigator.vibrate([200, 100, 200]);
        } catch (e) { /* ignore */ }
      } else {
        paint();
      }
    }, 1000);
  }

  /** Останавливает таймер карточки. */
  function stopCardTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  /** Игрок нажал «Правда» или «Действие». */
  function chooseType(type) {
    const session = state.activeSession;
    if (!session || session.currentCardId) return;
    const player = session.players[session.currentIdx];
    if (!player) return;
    const pool = enabledCards();
    const check = engine.canChooseType(pool, session, player.id, type);
    if (!check.allowed) {
      toast(check.reason, 'warning');
      renderGame();
      return;
    }
    const result = engine.drawCard(pool, session, type);
    if (!result) {
      toast('Не удалось выбрать карточку. Попробуйте ещё раз.', 'warning');
      renderGame();
      return;
    }
    session.currentCardId = result.card.id;
    session.currentChosenType = type;
    saveState();
    if (result.fallback) toast('В выбранных категориях не осталось подходящих карточек — выпала карточка из другой категории.', 'info', 3800);
    renderGame();
  }

  /** Игрок отметил выполнение или провал карточки. */
  function resolveCard(completed) {
    const session = state.activeSession;
    if (!session || !session.currentCardId) return;
    const result = engine.resolveCurrentCard(session, enabledCards(), completed);
    if (!result) {
      session.currentCardId = null;
      session.currentChosenType = null;
      saveState();
      toast('Карточка не найдена — ход пропущен.', 'error');
      renderGame();
      return;
    }
    saveState();
    stopCardTimer();
    const delta = result.delta;
    const deltaText = delta > 0 ? '+' + delta : delta < 0 ? '−' + Math.abs(delta) : '0';
    toast(deltaText + ' ' + utils.plural(Math.abs(delta), 'очко', 'очка', 'очков') + ' · ' + (DIFF_LABELS[result.card.difficulty] || result.card.difficulty), completed ? 'success' : 'warning', 2300);
    renderGame();
  }

  /** Завершение игры с подтверждением. */
  async function finishGame() {
    if (!state.activeSession) return;
    const ok = await confirmDialog('Закончить игру?', 'Результаты будут показаны на экране, но не сохранятся в истории.', 'Закончить', true);
    if (!ok) return;
    finishSession();
  }

  /** Завершает сессию и открывает результаты. */
  function finishSession() {
    const session = state.activeSession;
    if (!session) return;
    session.status = 'finished';
    lastResults = session;
    state.activeSession = null;
    iterationDialogOpen = false;
    saveState();
    stopCardTimer();
    go('results');
  }

  // ------------------------------------------------------------
  // Результаты
  // ------------------------------------------------------------
  /** Отрисовывает экран результатов. */
  function renderResults() {
    const session = lastResults;
    if (!session) {
      $('screen-results').innerHTML =
        topbarHTML({ title: 'Результаты', back: { action: 'nav-home' } }) +
        '<div class="empty"><span class="empty__icon">' + icon('flag') + '</span>Завершённых игр нет.</div>' +
        '<div style="margin-top:14px"><button type="button" class="btn btn--primary btn--block" data-action="results-home">На главную</button></div>';
      return;
    }
    const rows = session.players.map(function (player) {
      const score = Number(player.score) || 0;
      return '<tr><td>' + utils.esc(player.name) + '</td>' +
        '<td class="num ' + (score > 0 ? 'score-pos' : score < 0 ? 'score-neg' : 'score-zero') + '">' + utils.esc(utils.signed(score)) + '</td>' +
        '<td class="num">' + (Number(player.completed) || 0) + '</td>' +
        '<td class="num">' + (Number(player.failed) || 0) + '</td></tr>';
    }).join('');

    const breakdown = session.players.map(function (player) {
      const stats = engine.difficultyStats(session, player.id);
      const pills = DIFFICULTIES.map(function (difficulty) {
        const item = stats[difficulty];
        return '<span class="breakdown-pill">' + utils.esc(DIFF_LABELS[difficulty]) + ' <b>' + icon('check') + item.completed + '</b> <i>' + icon('close') + item.failed + '</i></span>';
      }).join('');
      return '<div class="breakdown-row"><div class="breakdown-row__name">' + utils.esc(player.name) + '</div>' + pills + '</div>';
    }).join('');

    const failedTurns = engine.uncompletedTurns(session);
    const failList = failedTurns.length
      ? failedTurns.map(function (turn) {
        return '<div class="fail-item"><div class="fail-item__top">' +
          '<span class="badge">' + utils.esc(turn.playerName) + '</span>' +
          diffBadgeHTML(turn.difficulty) +
          '<span class="fail-item__penalty">' + utils.esc(utils.signed(turn.points)) + '</span></div>' +
          '<div class="fail-item__text">' + utils.esc(turn.cardText) + '</div></div>';
      }).join('')
      : '<div class="empty"><span class="empty__icon">' + icon('check') + '</span>Невыполненных карточек нет.</div>';

    $('screen-results').innerHTML =
      '<div class="result-hero"><div class="result-hero__kicker">' + icon('flag') + '<span>Финиш · итоги партии</span></div><h1>Игра завершена</h1>' +
        '<p>Кругов: ' + session.iteration + ' · ходов: ' + (session.turns || []).length + '</p></div>' +
      '<div class="stack stack--lg">' +
        '<div class="stack"><div class="section-title"><span>Игроки</span></div>' +
          '<div class="table-wrap"><table><thead><tr><th>Игрок</th><th class="num">Очки</th><th class="num">Выполнено</th><th class="num">Не выполнено</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
        '</div>' +
        '<div class="stack"><div class="section-title"><span>Разбивка по сложностям</span></div><div class="diff-breakdown">' + breakdown + '</div>' +
          '<p class="form-hint"><span class="mark-ok">' + icon('check') + '</span> — выполнено, <span class="mark-fail">' + icon('close') + '</span> — не выполнено.</p></div>' +
        '<div class="stack"><div class="section-title"><span>Невыполненные карточки</span></div><div class="fail-list">' + failList + '</div></div>' +
        '<div class="stack stack--sm">' +
          '<button type="button" class="btn btn--primary btn--block" data-action="results-again">Играть снова</button>' +
          '<button type="button" class="btn btn--ghost btn--block" data-action="results-home">На главную</button>' +
        '</div>' +
        '<p class="form-hint center">История завершённых игр не сохраняется.</p>' +
      '</div>';
  }

  /** Запускает новую игру с теми же настройками и игроками. */
  function playAgain() {
    const session = lastResults;
    if (!session) { go('home'); return; }
    // Категории могли быть удалены после завершения игры — оставляем только живые.
    const categoryIds = (session.categoryIds || []).filter(function (id) {
      return state.categories.some(function (c) { return c.id === id && !c.isDisabled; });
    });
    if (!availableCardCount(categoryIds, session.allowUniversal)) {
      toast('В выбранных категориях больше нет доступных карточек. Настройте новую игру.', 'warning', 4200);
      setup = {
        categoryIds: categoryIds,
        companyId: null,
        players: session.players.map(function (p) { return { id: p.id, name: p.name }; }),
        difficulty: session.difficulty,
        rules: { player: !!session.rules.player, global: !!session.rules.global },
        allowUniversal: !!session.allowUniversal,
        points: utils.clone(session.points)
      };
      go('setup1');
      return;
    }
    state.activeSession = engine.createSession({
      categoryIds: categoryIds,
      difficulty: session.difficulty,
      allowUniversal: session.allowUniversal,
      rules: session.rules,
      points: session.points,
      players: session.players
    });
    lastResults = null;
    saveState();
    go('game');
  }

  // ------------------------------------------------------------
  // Категории и карточки
  // ------------------------------------------------------------
  /** Список категорий. */
  function renderCategories() {
    const rows = state.categories.map(function (cat) {
      const total = state.cards.filter(function (c) { return c.categoryId === cat.id; }).length;
      const active = state.cards.filter(function (c) { return c.categoryId === cat.id && !c.isArchived; }).length;
      const toggleTitle = cat.isDisabled
        ? 'Категория выключена. Включите, чтобы вернуть её карточки в игру.'
        : 'Выключить категорию: её карточки не будут участвовать в игре и не попадут в экспорт.';
      return '<div class="category-row">' +
        '<button type="button" class="list-row list-row--button" data-action="open-category" data-id="' + utils.esc(cat.id) + '">' +
          '<span class="list-row__icon">' + (cat.isStock ? icon('archive') : icon('folder')) + '</span>' +
          '<span class="list-row__body"><span class="list-row__title">' + utils.esc(cat.name) + '</span>' +
          '<span class="list-row__meta">' + active + ' доступно · ' + total + ' всего' + (cat.isStock ? ' · стоковая' : '') + (cat.isDisabled ? ' · выключена' : '') + '</span></span>' +
          '<span class="list-row__arrow">' + icon('chevron') + '</span>' +
        '</button>' +
        '<label class="switch" title="' + utils.esc(toggleTitle) + '">' +
          '<input type="checkbox" data-role="category-enabled" data-id="' + utils.esc(cat.id) + '" aria-label="Участвует в игре"' + (cat.isDisabled ? '' : ' checked') + '>' +
          '<span class="switch__track"></span>' +
        '</label>' +
      '</div>';
    }).join('');

    $('screen-categories').innerHTML =
      topbarHTML({ title: 'Категории', sub: 'Управление колодой', back: { action: 'nav-home' } }) +
      '<div class="stack">' +
        (rows ? '<div class="list">' + rows + '</div>' : '<div class="empty"><span class="empty__icon">' + icon('decks') + '</span>Категорий пока нет.</div>') +
        '<button type="button" class="btn btn--primary btn--block" data-action="category-create">+ Создать категорию</button>' +
        '<p class="form-hint">Стоковые категории нельзя переименовать или удалить. Свои категории можно редактировать и удалять с переносом карточек. Переключатель справа выключает категорию: её карточки не выпадают в игре и не попадают в экспорт.</p>' +
      '</div>';
  }

  /** Открывает детали категории. */
  function openCategory(id) {
    currentCategoryId = id;
    go('category');
  }

  /** Детали категории и список карточек. */
  function renderCategory() {
    const category = state.categories.find(function (c) { return c.id === currentCategoryId; });
    if (!category) { go('categories'); return; }
    const cards = state.cards.filter(function (c) { return c.categoryId === category.id; });
    cards.sort(function (a, b) {
      const da = DIFFICULTIES.indexOf(a.difficulty);
      const db = DIFFICULTIES.indexOf(b.difficulty);
      if (da !== db) return da - db;
      const ta = TYPES.indexOf(a.type);
      const tb = TYPES.indexOf(b.type);
      return ta - tb;
    });
    const rows = cards.map(function (card) {
      const stockActions = '<button type="button" class="btn btn--sm btn--ghost" data-action="card-view" data-id="' + utils.esc(card.id) + '">Просмотр</button>' +
        '<button type="button" class="btn btn--sm btn--ghost" data-action="card-archive" data-id="' + utils.esc(card.id) + '">' + (card.isArchived ? 'Показать' : 'Скрыть') + '</button>';
      const userActions = '<button type="button" class="btn btn--sm btn--ghost" data-action="card-edit" data-id="' + utils.esc(card.id) + '">Изменить</button>' +
        '<button type="button" class="btn btn--sm btn--danger" data-action="card-delete" data-id="' + utils.esc(card.id) + '">Удалить</button>';
      const mediaCount = (card.media || []).length;
      return '<div class="card-item' + (card.isArchived ? ' card-item--archived' : '') + '">' +
        '<div class="card-item__top"><div class="card-item__body">' +
          '<div class="card-item__meta">' + typeBadgeHTML(card.type) + diffBadgeHTML(card.difficulty) +
            (card.isArchived ? '<span class="badge badge--archived">скрыта</span>' : '') +
            (card.timer != null && Number(card.timer) > 0 ? '<span class="badge">' + icon('timer') + Number(card.timer) + ' с</span>' : '') +
            (mediaCount ? '<span class="badge">' + icon('image') + mediaCount + '</span>' : '') +
          '</div>' +
          '<p class="card-item__text">' + utils.esc(card.text) + '</p>' +
        '</div></div>' +
        '<div class="card-item__actions">' + (card.isStock ? stockActions : userActions) + '</div>' +
        '</div>';
    }).join('');

    $('screen-category').innerHTML =
      topbarHTML({
        title: category.name,
        sub: cards.length + ' ' + utils.plural(cards.length, 'карточка', 'карточки', 'карточек') + (category.isStock ? ' · стоковая' : ''),
        back: { action: 'nav-categories' },
        actions: category.isStock ? [] : [
          { action: 'category-rename', label: 'Переименовать', icon: icon('edit') },
          { action: 'category-delete', label: 'Удалить категорию', icon: icon('trash'), className: 'icon-btn--danger' }
        ]
      }) +
      '<div class="stack">' +
        '<label class="switch-row"><span class="switch-row__text"><span class="switch-row__title">Участвует в игре</span>' +
        '<span class="switch-row__sub">' + (category.isDisabled
          ? 'Категория выключена: её карточки не выпадают и не попадают в экспорт'
          : 'Карточки категории участвуют в игре и попадают в экспорт') + '</span></span>' +
        '<span class="switch"><input type="checkbox" data-role="category-enabled" data-id="' + utils.esc(category.id) + '" aria-label="Участвует в игре"' + (category.isDisabled ? '' : ' checked') + '><span class="switch__track"></span></span></label>' +
        '<button type="button" class="btn btn--primary btn--block" data-action="card-create">+ Добавить карточку</button>' +
        (rows ? '<div class="list">' + rows + '</div>' : '<div class="empty"><span class="empty__icon">' + icon('card') + '</span>В этой категории пока нет карточек.</div>') +
        (category.isStock ? '<p class="form-hint">Стоковые карточки можно скрыть — они останутся в списке с бейджем «скрыта», но не будут участвовать в игре.</p>' : '') +
      '</div>';
  }

  /** Создание пользовательской категории. */
  async function createCategoryFlow() {
    const result = await showModal({
      title: 'Новая категория',
      body: '<div class="field"><label for="category-name-input">Название</label><input class="input" id="category-name-input" maxlength="60" placeholder="Например, Офисная вечеринка" autofocus></div><div class="form-error" id="category-error"></div>',
      actions: [
        { label: 'Отмена', value: 'cancel', className: 'btn--ghost' },
        {
          label: 'Создать', value: 'ok', className: 'btn--primary',
          onClick: function (root) {
            const input = root.querySelector('#category-name-input');
            const name = input.value.trim();
            if (!name) {
              root.querySelector('#category-error').textContent = 'Введите название категории.';
              input.focus();
              return false;
            }
            state.categories.push({ id: utils.uid(), name: name, isStock: false });
            saveState();
            renderCategories();
            toast('Категория создана', 'success');
            return true;
          }
        }
      ]
    });
    if (result === 'ok' && currentScreen === 'categories') renderCategories();
  }

  /** Переименование пользовательской категории. */
  async function renameCategoryFlow() {
    const category = state.categories.find(function (c) { return c.id === currentCategoryId; });
    if (!category || category.isStock) { toast('Стоковую категорию нельзя переименовать.', 'warning'); return; }
    await showModal({
      title: 'Переименовать категорию',
      body: '<div class="field"><label for="category-name-input">Название</label><input class="input" id="category-name-input" maxlength="60" value="' + utils.esc(category.name) + '" autofocus></div><div class="form-error" id="category-error"></div>',
      actions: [
        { label: 'Отмена', value: 'cancel', className: 'btn--ghost' },
        {
          label: 'Сохранить', value: 'ok', className: 'btn--primary',
          onClick: function (root) {
            const input = root.querySelector('#category-name-input');
            const name = input.value.trim();
            if (!name) {
              root.querySelector('#category-error').textContent = 'Введите название категории.';
              input.focus();
              return false;
            }
            category.name = name;
            saveState();
            renderCategory();
            toast('Категория переименована', 'success');
            return true;
          }
        }
      ]
    });
  }

  /** Удаление пользовательской категории с переносом карточек. */
  async function deleteCategoryFlow() {
    const category = state.categories.find(function (c) { return c.id === currentCategoryId; });
    if (!category) return;
    if (!engine.canDeleteCategory(category)) { toast('Стоковую категорию нельзя удалить.', 'warning'); return; }
    const cards = state.cards.filter(function (c) { return c.categoryId === category.id; });

    if (!cards.length) {
      const ok = await confirmDialog('Удалить категорию?', 'Категория «' + utils.esc(category.name) + '» будет удалена. Карточек в ней нет.', 'Удалить', true);
      if (!ok) return;
      state.categories = state.categories.filter(function (c) { return c.id !== category.id; });
      if (state.activeSession) {
        state.activeSession.categoryIds = (state.activeSession.categoryIds || []).filter(function (id) { return id !== category.id; });
      }
      saveState();
      currentCategoryId = null;
      go('categories');
      toast('Категория удалена', 'success');
      return;
    }

    const targets = state.categories.filter(function (c) { return c.id !== category.id; });
    if (!targets.length) { toast('Нужна другая категория для переноса карточек.', 'error'); return; }

    let deletion = null;
    const targetOptions = targets.map(function (c) {
      return '<option value="' + utils.esc(c.id) + '">' + utils.esc(c.name) + (c.isStock ? ' (стоковая)' : '') + '</option>';
    }).join('');
    const hasStockCards = cards.some(function (card) { return card.isStock; });
    const checkRows = cards.map(function (card) {
      const locked = !!card.isStock;
      return '<label class="check-row' + (locked ? ' check-row--locked' : '') + '"><input type="checkbox" data-delete-keep value="' + utils.esc(card.id) + '" checked' + (locked ? ' disabled' : '') + '>' +
        '<span class="check-row__text">' + utils.esc(card.text) + '</span>' +
        '<span class="check-row__meta">' + (locked ? 'стоковая · переносится' : utils.esc(DIFF_LABELS[card.difficulty])) + '</span></label>';
    }).join('');

    const result = await showModal({
      title: 'Удалить категорию?',
      body: '<p>Отмеченные карточки будут перенесены в выбранную категорию. Неотмеченные — удалены вместе с их локальными медиафайлами.' + (hasStockCards ? ' Стоковые карточки переносятся всегда.' : '') + '</p>' +
        '<div class="field"><label for="delete-target">Категория для переноса</label><select class="select" id="delete-target">' + targetOptions + '</select></div>' +
        '<div class="field"><span class="field__label">Карточки (' + cards.length + ')</span><div class="check-list modal-scroll">' + checkRows + '</div></div>' +
        '<div class="form-error" id="delete-error"></div>',
      actions: [
        { label: 'Отмена', value: 'cancel', className: 'btn--ghost' },
        {
          label: 'Удалить категорию', value: 'ok', className: 'btn--danger',
          onClick: async function (root) {
            const targetId = root.querySelector('#delete-target').value;
            const keep = Array.prototype.slice.call(root.querySelectorAll('[data-delete-keep]:checked')).map(function (input) { return input.value; });
            // Стоковые карточки переносим всегда, даже если отметку сняли через DOM.
            cards.forEach(function (card) {
              if (card.isStock && keep.indexOf(card.id) === -1) keep.push(card.id);
            });
            if (!targetId) {
              root.querySelector('#delete-error').textContent = 'Выберите категорию для переноса.';
              return false;
            }
            const res = engine.deleteCategoryWithTransfer(state, category.id, targetId, keep);
            if (!res.ok) {
              root.querySelector('#delete-error').textContent = res.reason || 'Не удалось удалить категорию.';
              return false;
            }
            for (const card of res.removedCards) await deleteCardMedia(card);
            state = res.state;
            saveState();
            deletion = res;
            return true;
          }
        }
      ]
    });

    if (result === 'ok' && deletion) {
      currentCategoryId = null;
      go('categories');
      toast('Перенесено: ' + deletion.movedCount + ' · удалено: ' + deletion.deletedCount, 'success', 3800);
    }
  }

  /** Просмотр стоковой карточки в модальном окне. */
  function showStockCardModal(cardId) {
    const card = state.cards.find(function (c) { return c.id === cardId; });
    if (!card) return;
    if (!card.isStock) { openCardEditor(card.id, card.categoryId); return; }
    const mediaHTML = mediaThumbsHTML(card.media || [], 'Медиа карточки');
    showModal({
      title: 'Просмотр карточки',
      body: '<div class="row row--wrap" style="margin-bottom:10px">' + typeBadgeHTML(card.type) + diffBadgeHTML(card.difficulty) +
        (card.isArchived ? '<span class="badge badge--archived">скрыта</span>' : '') +
        (card.timer != null && Number(card.timer) > 0 ? '<span class="badge">' + icon('timer') + Number(card.timer) + ' с</span>' : '') + '</div>' +
        '<p class="game-card__text" style="margin-top:0">' + utils.esc(card.text) + '</p>' +
        '<p class="form-hint">Стоковую карточку нельзя редактировать. Её можно только скрыть или показать снова.</p>' + mediaHTML,
      actions: [
        { label: 'Закрыть', value: 'close', className: 'btn--ghost' },
        {
          label: card.isArchived ? 'Показать карточку' : 'Скрыть карточку', value: 'toggle', className: 'btn--primary',
          onClick: function () {
            card.isArchived = !card.isArchived;
            if (card.isArchived && state.activeSession && state.activeSession.currentCardId === card.id) {
              state.activeSession.currentCardId = null;
              state.activeSession.currentChosenType = null;
            }
            saveState();
            renderCategory();
            toast(card.isArchived ? 'Карточка скрыта' : 'Карточка снова доступна', 'success');
            return true;
          }
        }
      ],
      onMount: function (root) { hydrateMediaThumbs(root); }
    });
  }

  /** Переключает скрытие карточки (доступно для стоковых). */
  function toggleCardArchive(cardId) {
    const card = state.cards.find(function (c) { return c.id === cardId; });
    if (!card) return;
    card.isArchived = !card.isArchived;
    if (card.isArchived && state.activeSession && state.activeSession.currentCardId === card.id) {
      state.activeSession.currentCardId = null;
      state.activeSession.currentChosenType = null;
    }
    saveState();
    renderCategory();
    toast(card.isArchived ? 'Карточка скрыта' : 'Карточка снова доступна', 'success');
  }

  /** Удаление карточки (только пользовательской). */
  async function deleteCardFlow(cardId) {
    const card = state.cards.find(function (c) { return c.id === cardId; });
    if (!card) return;
    if (!engine.canDeleteCard(card)) { toast('Стоковую карточку нельзя удалить.', 'warning'); return; }
    const ok = await confirmDialog('Удалить карточку?', 'Карточка и её локальные медиафайлы будут удалены. Это действие необратимо.', 'Удалить', true);
    if (!ok) return;
    await deleteCardMedia(card);
    if (state.activeSession && state.activeSession.currentCardId === card.id) {
      state.activeSession.currentCardId = null;
      state.activeSession.currentChosenType = null;
    }
    state.cards = state.cards.filter(function (c) { return c.id !== card.id; });
    saveState();
    renderCategory();
    toast('Карточка удалена', 'success');
  }

  /** Удаляет локальные Blob-файлы карточки. */
  async function deleteCardMedia(card) {
    if (!card || !Array.isArray(card.media)) return;
    for (const m of card.media) {
      if (m && m.source === 'local') await deleteLocalMedia(m.uri);
    }
  }

  // ------------------------------------------------------------
  // Редактор карточки
  // ------------------------------------------------------------
  /** Открывает редактор карточки (стоковые — только просмотр). */
  function openCardEditor(cardId, categoryId) {
    let card = null;
    if (cardId) {
      card = state.cards.find(function (c) { return c.id === cardId; });
      if (!card) { toast('Карточка не найдена.', 'error'); return; }
      if (card.isStock) { showStockCardModal(card.id); return; }
    }
    const fallbackCategory = (card && card.categoryId) || categoryId || (state.categories[0] && state.categories[0].id);
    if (!fallbackCategory) { toast('Сначала создайте категорию.', 'warning'); return; }
    editor = {
      cardId: card ? card.id : null,
      returnCategoryId: categoryId || fallbackCategory,
      categoryId: card ? card.categoryId : fallbackCategory,
      type: card ? card.type : 'truth',
      difficulty: card ? card.difficulty : 'easy',
      media: card ? utils.clone(card.media || []) : [],
      originalMedia: card ? utils.clone(card.media || []) : [],
      newLocalKeys: new Set()
    };
    go('editor');
  }

  /** Отрисовывает редактор карточки. */
  function renderEditor() {
    if (!editor) { go('categories'); return; }
    const card = editor.cardId ? state.cards.find(function (c) { return c.id === editor.cardId; }) : null;
    if (editor.cardId && (!card || card.isStock)) {
      toast('Эту карточку нельзя редактировать.', 'warning');
      editor = null;
      go('categories');
      return;
    }
    const categoryOptions = state.categories.map(function (cat) {
      return '<option value="' + utils.esc(cat.id) + '"' + (cat.id === editor.categoryId ? ' selected' : '') + '>' + utils.esc(cat.name) + '</option>';
    }).join('');
    const typeButtons = TYPES.map(function (type) {
      return '<button type="button" class="seg__btn' + (editor.type === type ? ' seg__btn--on' : '') + '" data-action="editor-type" data-value="' + type + '">' + utils.esc(TYPE_LABELS[type]) + '</button>';
    }).join('');
    const diffButtons = DIFFICULTIES.map(function (difficulty) {
      return '<button type="button" class="diff-btn' + (editor.difficulty === difficulty ? ' diff-btn--on' : '') + '" data-action="editor-difficulty" data-value="' + difficulty + '">' +
        '<div class="diff-btn__name">' + utils.esc(DIFF_LABELS[difficulty]) + '</div></button>';
    }).join('');

    $('screen-editor').innerHTML =
      topbarHTML({
        title: editor.cardId ? 'Редактировать карточку' : 'Новая карточка',
        sub: card ? 'Пользовательская карточка' : 'Будет добавлена в выбранную категорию',
        back: { action: 'editor-cancel' }
      }) +
      '<div class="stack stack--lg">' +
        '<div class="field"><span class="field__label">Тип</span><div class="seg">' + typeButtons + '</div></div>' +
        '<div class="field"><span class="field__label">Сложность</span><div class="diff-grid">' + diffButtons + '</div></div>' +
        '<div class="field"><label for="card-category">Категория</label><select class="select" id="card-category">' + categoryOptions + '</select></div>' +
        '<div class="field"><label for="card-text">Текст карточки</label><textarea class="textarea" id="card-text" maxlength="1200" placeholder="Введите вопрос или задание...">' + utils.esc(card ? card.text : '') + '</textarea></div>' +
        '<div class="field"><label for="card-timer-input">Таймер, секунд (необязательно)</label>' +
          '<input class="input" id="card-timer-input" type="number" inputmode="numeric" min="0" max="600" step="1" value="' + (card && card.timer != null ? Number(card.timer) : '') + '" placeholder="Без таймера">' +
          '<span class="form-hint">Целое число от 0 до 600. 0 или пусто — без таймера.</span></div>' +
        '<div class="stack">' +
          '<div class="section-title"><span>Медиа</span><span id="editor-media-size" class="small muted"></span></div>' +
          '<div class="row row--wrap">' +
            '<label class="btn btn--sm btn--ghost" for="editor-file">' + icon('paperclip') + 'Добавить файл</label>' +
            '<input type="file" id="editor-file" accept="image/*,video/*" multiple hidden>' +
            '<button type="button" class="btn btn--sm btn--ghost" data-action="editor-add-link">' + icon('link') + 'Добавить ссылку</button>' +
          '</div>' +
          '<div id="editor-media"></div>' +
          '<p class="form-hint">Локальные файлы хранятся на устройстве. Оригиналы не удаляются. Видео воспроизводится по кнопке, без автоплея.</p>' +
        '</div>' +
        '<div class="form-error" id="editor-error"></div>' +
        '<div class="stack stack--sm">' +
          '<button type="button" class="btn btn--primary btn--block" data-action="editor-save">Сохранить</button>' +
          (editor.cardId ? '<button type="button" class="btn btn--danger btn--block" data-action="editor-delete">Удалить карточку</button>' : '') +
          '<button type="button" class="btn btn--ghost btn--block" data-action="editor-cancel">Отмена</button>' +
        '</div>' +
      '</div>';
    renderEditorMedia();
  }

  /** Меняет тип в редакторе без перерисовки формы. */
  function setEditorType(type) {
    if (!editor || !utils.isType(type)) return;
    editor.type = type;
    Array.prototype.forEach.call(document.querySelectorAll('[data-action="editor-type"]'), function (btn) {
      btn.classList.toggle('seg__btn--on', btn.dataset.value === type);
    });
  }

  /** Меняет сложность в редакторе без перерисовки формы. */
  function setEditorDifficulty(difficulty) {
    if (!editor || !utils.isDifficulty(difficulty)) return;
    editor.difficulty = difficulty;
    Array.prototype.forEach.call(document.querySelectorAll('[data-action="editor-difficulty"]'), function (btn) {
      btn.classList.toggle('diff-btn--on', btn.dataset.value === difficulty);
    });
  }

  /** Отрисовывает список медиа редактора. */
  function renderEditorMedia() {
    const root = $('editor-media');
    if (!root || !editor) return;
    if (!editor.media.length) {
      root.innerHTML = '<div class="empty"><span class="empty__icon">' + icon('image') + '</span>Медиа пока нет.</div>';
    } else {
      root.innerHTML = '<div class="media-list">' + editor.media.map(function (m, index) {
        const name = m.name || (m.source === 'link' ? m.uri : 'Файл');
        const meta = m.source === 'link' ? 'ссылка' : utils.formatBytes(m.size || 0);
        return '<div class="media-row">' +
          '<button type="button" class="media-row__thumb" data-action="editor-preview-media" data-index="' + index + '" data-uri="' + utils.esc(m.uri) + '" data-kind="' + utils.esc(m.kind) + '"><span class="media-thumb__loading">…</span></button>' +
          '<div class="media-row__body"><div class="media-row__name">' + utils.esc(name) + '</div>' +
          '<div class="media-row__meta">' + meta + ' · ' + (m.kind === 'video' ? 'видео' : 'изображение') + '</div></div>' +
          '<button type="button" class="icon-btn icon-btn--danger" data-action="editor-remove-media" data-index="' + index + '" aria-label="Удалить медиа">' + icon('close') + '</button>' +
          '</div>';
      }).join('') + '</div>';
      hydrateMediaThumbs(root);
    }
    const sizeEl = $('editor-media-size');
    if (sizeEl) {
      const total = mediaTotalSize(editor.media);
      sizeEl.textContent = utils.formatBytes(total) + ' из ' + utils.formatBytes(MEDIA_LIMIT);
      sizeEl.classList.toggle('form-error', total > MEDIA_LIMIT);
    }
  }

  /** Добавляет локальные файлы в редактор. */
  async function handleEditorFiles(files) {
    if (!editor || !files || !files.length) return;
    let added = 0;
    for (const file of Array.prototype.slice.call(files)) {
      const mime = String(file.type || '');
      const isImage = mime.indexOf('image/') === 0;
      const isVideo = mime.indexOf('video/') === 0;
      if (!isImage && !isVideo) {
        toast('Файл «' + file.name + '» пропущен: только изображения и видео.', 'warning', 3800);
        continue;
      }
      const key = utils.uid();
      try {
        await idbPutMedia(key, file);
      } catch (e) {
        console.error(e);
        toast('Не удалось сохранить файл «' + file.name + '».', 'error', 3800);
        continue;
      }
      editor.media.push({
        kind: isVideo ? 'video' : 'image',
        source: 'local',
        uri: 'local:' + key,
        name: file.name || 'media',
        size: file.size || 0,
        mimeType: mime
      });
      editor.newLocalKeys.add(key);
      added++;
    }
    if (added) {
      renderEditorMedia();
      const total = mediaTotalSize(editor.media);
      if (total > MEDIA_LIMIT) {
        toast('Медиа занимают больше 500 МБ. Добавление не заблокировано, но экспорт может быть тяжёлым.', 'warning', 5000);
      }
    }
  }

  /** Добавление медиа по ссылке. */
  async function addMediaLinkFlow() {
    if (!editor) return;
    await showModal({
      title: 'Добавить ссылку',
      body: '<div class="field"><label for="media-url-input">URL (http или https)</label><input class="input" id="media-url-input" type="url" placeholder="https://..." autofocus></div>' +
        '<div class="field"><label for="media-kind-select">Тип медиа</label><select class="select" id="media-kind-select"><option value="image">Изображение</option><option value="video">Видео</option></select></div>' +
        '<div class="form-error" id="media-error"></div>',
      actions: [
        { label: 'Отмена', value: 'cancel', className: 'btn--ghost' },
        {
          label: 'Добавить', value: 'ok', className: 'btn--primary',
          onClick: function (root) {
            const input = root.querySelector('#media-url-input');
            const url = utils.safeHttpUrl(input.value.trim());
            if (!url) {
              root.querySelector('#media-error').textContent = 'Введите корректную ссылку http:// или https://.';
              input.focus();
              return false;
            }
            const kind = root.querySelector('#media-kind-select').value === 'video' ? 'video' : 'image';
            editor.media.push({ kind: kind, source: 'link', uri: url, name: '', size: 0, mimeType: '' });
            renderEditorMedia();
            toast('Ссылка добавлена', 'success');
            return true;
          }
        }
      ]
    });
  }

  /** Удаляет медиа из редактора. */
  async function removeEditorMedia(index) {
    if (!editor) return;
    const media = editor.media[index];
    if (!media) return;
    if (media.source === 'local' && String(media.uri).indexOf('local:') === 0) {
      const key = String(media.uri).slice(6);
      if (editor.newLocalKeys.has(key)) {
        await deleteLocalMedia(media.uri);
        editor.newLocalKeys.delete(key);
      }
    }
    editor.media.splice(index, 1);
    renderEditorMedia();
  }

  /** Сохраняет карточку из редактора. */
  async function saveEditor() {
    if (!editor) return;
    const textEl = $('card-text');
    const categoryEl = $('card-category');
    const timerEl = $('card-timer-input');
    const errorEl = $('editor-error');
    const text = textEl ? textEl.value.trim() : '';
    const categoryId = categoryEl ? categoryEl.value : editor.categoryId;
    if (!text) {
      if (errorEl) errorEl.textContent = 'Введите текст карточки.';
      if (textEl) textEl.focus();
      return;
    }
    if (!state.categories.some(function (c) { return c.id === categoryId; })) {
      if (errorEl) errorEl.textContent = 'Выберите существующую категорию.';
      return;
    }
    let timer = null;
    if (timerEl && String(timerEl.value).trim() !== '') {
      const parsed = Number(timerEl.value);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 600) {
        if (errorEl) errorEl.textContent = 'Таймер должен быть целым числом от 0 до 600 секунд.';
        return;
      }
      timer = parsed > 0 ? parsed : null;
    }
    const existing = editor.cardId ? state.cards.find(function (c) { return c.id === editor.cardId; }) : null;
    if (existing && existing.isStock) { toast('Стоковую карточку нельзя редактировать.', 'warning'); return; }
    const media = utils.clone(editor.media);
    if (existing) {
      const removed = editor.originalMedia.filter(function (oldMedia) {
        return oldMedia.source === 'local' && !media.some(function (m) { return m.uri === oldMedia.uri; });
      });
      for (const m of removed) await deleteLocalMedia(m.uri);
      existing.categoryId = categoryId;
      existing.type = editor.type;
      existing.difficulty = editor.difficulty;
      existing.text = text;
      existing.timer = timer;
      existing.media = media;
    } else {
      state.cards.push({
        id: utils.uid(),
        categoryId: categoryId,
        type: editor.type,
        difficulty: editor.difficulty,
        text: text,
        timer: timer,
        media: media,
        isStock: false,
        isArchived: false
      });
    }
    saveState();
    editor = null;
    currentCategoryId = categoryId;
    go('category');
    toast('Карточка сохранена', 'success');
  }

  /** Отменяет редактирование и удаляет новые локальные файлы. */
  async function cancelEditor() {
    if (editor) {
      for (const key of Array.from(editor.newLocalKeys)) {
        await deleteLocalMedia('local:' + key);
      }
      const returnId = editor.returnCategoryId;
      editor = null;
      if (state.categories.some(function (c) { return c.id === returnId; })) {
        currentCategoryId = returnId;
        go('category');
      } else {
        go('categories');
      }
    } else {
      go('categories');
    }
  }

  /** Удаляет карточку из редактора. */
  async function deleteEditorCard() {
    if (!editor || !editor.cardId) return;
    const card = state.cards.find(function (c) { return c.id === editor.cardId; });
    if (!card) { editor = null; go('categories'); return; }
    if (!engine.canDeleteCard(card)) { toast('Стоковую карточку нельзя удалить.', 'warning'); return; }
    const ok = await confirmDialog('Удалить карточку?', 'Карточка и её локальные медиафайлы будут удалены. Это действие необратимо.', 'Удалить', true);
    if (!ok) return;
    await deleteCardMedia(card);
    if (state.activeSession && state.activeSession.currentCardId === card.id) {
      state.activeSession.currentCardId = null;
      state.activeSession.currentChosenType = null;
    }
    state.cards = state.cards.filter(function (c) { return c.id !== card.id; });
    saveState();
    const returnId = editor.returnCategoryId;
    editor = null;
    currentCategoryId = returnId;
    saveState();
    if (state.categories.some(function (c) { return c.id === returnId; })) go('category');
    else go('categories');
    toast('Карточка удалена', 'success');
  }

  // ------------------------------------------------------------
  // Медиа: миниатюры и полноэкранный просмотрщик
  // ------------------------------------------------------------
  /** HTML-галерея миниатюр; регистрирует набор для просмотрщика. */
  function mediaThumbsHTML(media, title) {
    const items = (media || []).filter(function (m) { return m && m.uri; });
    // На экране одновременно живёт только одна галерея, поэтому старые
    // наборы не копим — иначе Map растёт с каждой перерисовкой.
    mediaSets.clear();
    if (!items.length) return '';
    const setId = 'ms' + (++mediaSetCounter);
    mediaSets.set(setId, { items: items.slice(), title: title || '' });
    return '<div class="media-grid">' + items.map(function (m, index) {
      return '<button type="button" class="media-thumb" data-action="media-open" data-set="' + setId + '" data-index="' + index + '" data-uri="' + utils.esc(m.uri) + '" data-kind="' + (m.kind === 'video' ? 'video' : 'image') + '">' +
        '<span class="media-thumb__loading">…</span>' +
        '<span class="media-thumb__badge">' + (m.kind === 'video' ? 'видео' : 'фото') + '</span>' +
        '</button>';
    }).join('') + '</div>';
  }

  /** Подгружает миниатюры внутри root. */
  function hydrateMediaThumbs(root) {
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll('.media-thumb, .media-row__thumb'), function (el) {
      if (el.dataset.hydrated === '1') return;
      el.dataset.hydrated = '1';
      loadThumb(el, el.dataset.uri, el.dataset.kind === 'video' ? 'video' : 'image');
    });
  }

  /** Загружает одну миниатюру. */
  async function loadThumb(el, uri, kind) {
    let src = uri;
    if (!uri) { el.innerHTML = '<span class="media-thumb__loading">нет медиа</span>'; return; }
    if (String(uri).indexOf('local:') === 0) {
      try { src = await mediaObjectURL(uri); } catch (e) {
        el.innerHTML = '<span class="media-thumb__loading">нет файла</span>';
        return;
      }
    } else {
      src = utils.safeHttpUrl(uri);
      if (!src) { el.innerHTML = '<span class="media-thumb__loading">ссылка</span>'; return; }
    }
    const loading = el.querySelector('.media-thumb__loading');
    if (loading) loading.remove();
    if (kind === 'video') {
      const video = document.createElement('video');
      video.src = src;
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.addEventListener('error', function () {
        el.innerHTML = '<span class="media-thumb__loading">нет видео</span>';
      });
      el.insertBefore(video, el.firstChild);
      const play = document.createElement('span');
      play.className = 'media-thumb__play';
      play.innerHTML = icon('play');
      el.appendChild(play);
    } else {
      const img = document.createElement('img');
      img.alt = '';
      img.src = src;
      img.onerror = function () { el.innerHTML = '<span class="media-thumb__loading">нет фото</span>'; };
      el.insertBefore(img, el.firstChild);
    }
  }

  /** Является ли запись GIF (анимированное, без звука). */
  function isGifMedia(m) {
    if (!m || m.kind !== 'image') return false;
    const mime = String(m.mimeType || m.mime_type || '').toLowerCase();
    if (mime.indexOf('gif') !== -1) return true;
    const uri = String(m.uri || '').toLowerCase().split(/[?#]/)[0];
    return uri.slice(-4) === '.gif';
  }

  /**
   * Инлайн-медиа карточки в игре: видео и GIF воспроизводятся прямо
   * в карточке, без полноэкранного просмотрщика. Видео — с нативными
   * контролами, зациклено и по умолчанию без звука.
   */
  function gameInlineMediaHTML(media) {
    const items = (media || []).filter(function (m) { return m && m.uri; });
    if (!items.length) return '';
    const figures = items.map(function (m, index) {
      const source = m.source === 'link' ? 'link' : 'local';
      const dataAttr = ' data-uri="' + utils.esc(m.uri) + '" data-source="' + source + '"';
      if (m.kind === 'video') {
        return '<figure class="game-media game-media--video">' +
          '<video class="game-media__video"' + dataAttr + ' controls autoplay muted loop playsinline preload="metadata" aria-label="Видео карточки"></video>' +
          '<button type="button" class="icon-btn game-media__vol" data-action="toggle-media-volume" aria-label="Включить звук" title="Звук: выключен">' + icon('volumeOff') + '</button>' +
          '</figure>';
      }
      const badge = isGifMedia(m) ? '<span class="game-media__tag">gif</span>' : '';
      return '<figure class="game-media game-media--img">' +
        '<img class="game-media__img"' + dataAttr + ' alt="' + utils.esc(m.name || 'Медиа') + '" loading="lazy">' +
        badge +
        '</figure>';
    }).join('');
    return '<div class="game-media-grid">' + figures + '</div>';
  }

  /** Загружает источники инлайн-медиа в карточке игры. */
  function hydrateGameMedia(root) {
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll('.game-media__video[data-uri], .game-media__img[data-uri]'), function (el) {
      if (el.dataset.hydrated === '1') return;
      el.dataset.hydrated = '1';
      loadInlineGameMedia(el);
    });
  }

  /** Подставляет src в один инлайн-элемент медиа. */
  async function loadInlineGameMedia(el) {
    const uri = el.dataset.uri;
    let src = null;
    if (el.dataset.source === 'link') {
      src = utils.safeHttpUrl(uri);
    } else {
      try { src = await mediaObjectURL(uri); } catch (e) { src = null; }
    }
    if (!src) { failInlineGameMedia(el, el.tagName === 'VIDEO' ? 'нет видео' : 'нет файла'); return; }
    el.onerror = function () { failInlineGameMedia(el, el.tagName === 'VIDEO' ? 'не удалось загрузить видео' : 'не удалось загрузить файл'); };
    el.src = src;
  }

  /** Плейсхолдер для инлайн-медиа, которое не удалось загрузить. */
  function failInlineGameMedia(el, text) {
    const figure = el.closest('.game-media');
    if (!figure) return;
    const vol = figure.querySelector('.game-media__vol');
    if (vol) vol.remove();
    el.remove();
    figure.innerHTML = '<figcaption class="game-media__fail">' + utils.esc(text) + '</figcaption>';
  }

  /** Переключает звук у инлайн-видео в карточке игры. По умолчанию выключен. */
  function toggleGameMediaVolume(btn) {
    const figure = btn.closest('.game-media');
    const video = figure ? figure.querySelector('video') : null;
    if (!video) return;
    video.muted = !video.muted;
    if (!video.muted) video.volume = 1;
    btn.innerHTML = icon(video.muted ? 'volumeOff' : 'volumeOn');
    btn.setAttribute('aria-label', video.muted ? 'Включить звук' : 'Выключить звук');
    btn.title = video.muted ? 'Звук: выключен' : 'Звук: включён';
    btn.classList.toggle('game-media__vol--on', !video.muted);
  }

  /** Открывает полноэкранный просмотрщик. */
  function openMediaViewer(items, index, title) {
    const list = (items || []).filter(function (m) { return m && m.uri; });
    if (!list.length) return;
    const safeIndex = Math.max(0, Math.min(Number(index) || 0, list.length - 1));
    const alreadyOpen = !!activeMediaViewer || document.body.classList.contains('viewer-open');
    activeMediaViewer = { items: list, index: safeIndex, title: title || 'Медиа' };
    const el = $('media-viewer');
    if (!el) return;
    el.hidden = false;
    el.setAttribute('aria-hidden', 'false');
    if (!alreadyOpen) lockScroll();
    document.body.classList.add('viewer-open');
    renderMediaViewer();
  }

  /** Закрывает просмотрщик. */
  function closeMediaViewer() {
    const wasOpen = !!activeMediaViewer || document.body.classList.contains('viewer-open');
    const el = $('media-viewer');
    if (el) {
      el.hidden = true;
      el.setAttribute('aria-hidden', 'true');
      el.innerHTML = '';
    }
    activeMediaViewer = null;
    viewerToken++;
    document.body.classList.remove('viewer-open');
    if (wasOpen) unlockScroll();
  }

  /** Отрисовывает текущий элемент просмотрщика. */
  function renderMediaViewer() {
    const viewer = activeMediaViewer;
    const el = $('media-viewer');
    if (!viewer || !el) return;
    const m = viewer.items[viewer.index];
    if (!m) { closeMediaViewer(); return; }
    const isLink = m.source === 'link';
    el.innerHTML =
      '<div class="media-viewer__top">' +
        '<button type="button" class="icon-btn" data-action="media-close" aria-label="Закрыть">' + icon('close') + '</button>' +
        '<div class="media-viewer__title">' + utils.esc(viewer.title) + '</div>' +
        '<div class="media-viewer__counter">' + (viewer.index + 1) + ' / ' + viewer.items.length + '</div>' +
      '</div>' +
      '<div class="media-viewer__stage" id="media-stage"><div class="media-viewer__placeholder">Загрузка…</div></div>' +
      '<div class="media-viewer__bottom">' +
        '<div class="media-viewer__nav">' +
          '<button type="button" class="btn btn--sm btn--ghost" data-action="media-prev"' + (viewer.index === 0 ? ' disabled' : '') + '>' + icon('back') + 'Назад</button>' +
          '<button type="button" class="btn btn--sm btn--ghost" data-action="media-next"' + (viewer.index === viewer.items.length - 1 ? ' disabled' : '') + '>Вперёд' + icon('arrowRight') + '</button>' +
        '</div>' +
        (isLink ? '<button type="button" class="btn btn--sm btn--ghost" data-action="media-external">Открыть в браузере</button>' : '') +
      '</div>';
    loadViewerMedia(m);
  }

  /** Показывает заглушку в просмотрщике. */
  function viewerPlaceholder(message) {
    const stage = $('media-stage');
    if (!stage) return;
    stage.innerHTML = '<div class="media-viewer__placeholder"><span class="big">' + icon('image') + '</span>' + utils.esc(message) + '</div>';
  }

  /** Загружает текущее медиа в просмотрщик. */
  async function loadViewerMedia(m) {
    const token = ++viewerToken;
    let src = m.uri;
    if (m.source === 'local') {
      try { src = await mediaObjectURL(m.uri); } catch (e) {
        if (token === viewerToken) viewerPlaceholder('Локальный файл не найден в хранилище браузера.');
        return;
      }
    } else {
      src = utils.safeHttpUrl(m.uri);
      if (!src) { if (token === viewerToken) viewerPlaceholder('Некорректная ссылка.'); return; }
    }
    if (token !== viewerToken) return;
    const stage = $('media-stage');
    if (!stage) return;
    stage.innerHTML = '';
    if (m.kind === 'video') {
      const video = document.createElement('video');
      video.controls = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.src = src;
      video.addEventListener('error', function () {
        if (token === viewerToken) viewerPlaceholder('Не удалось загрузить видео. Возможно, нет сети или ссылка недоступна.');
      });
      stage.appendChild(video);
    } else {
      const img = document.createElement('img');
      img.alt = '';
      img.src = src;
      img.onerror = function () {
        if (token === viewerToken) viewerPlaceholder('Не удалось загрузить изображение. Возможно, нет сети или ссылка недоступна.');
      };
      stage.appendChild(img);
    }
  }

  /** Переключает медиа в просмотрщике. */
  function moveMediaViewer(delta) {
    if (!activeMediaViewer) return;
    const next = activeMediaViewer.index + delta;
    if (next < 0 || next >= activeMediaViewer.items.length) return;
    activeMediaViewer.index = next;
    renderMediaViewer();
  }

  /** Открывает ссылку на внешнее медиа в новой вкладке. */
  function openExternalMedia() {
    if (!activeMediaViewer) return;
    const m = activeMediaViewer.items[activeMediaViewer.index];
    if (!m || m.source !== 'link') return;
    const url = utils.safeHttpUrl(m.uri);
    if (!url) { toast('Некорректная ссылка.', 'error'); return; }
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    if (!opened) toast('Браузер заблокировал открытие новой вкладки.', 'warning');
  }

  // ------------------------------------------------------------
  // Компании
  // ------------------------------------------------------------
  /** Список компаний. */
  function renderCompanies() {
    const rows = state.companies.map(function (company) {
      const names = company.players.map(function (p) { return p.name; }).join(', ');
      return '<div class="list-row">' +
        '<span class="list-row__icon">' + icon('people') + '</span>' +
        '<span class="list-row__body"><span class="list-row__title">' + utils.esc(company.name) + '</span>' +
        '<span class="list-row__meta">' + company.players.length + ' ' + utils.plural(company.players.length, 'игрок', 'игрока', 'игроков') + ' · ' + utils.esc(names) + '</span></span>' +
        '<span class="list-row__actions">' +
          '<button type="button" class="icon-btn" data-action="company-edit" data-id="' + utils.esc(company.id) + '" aria-label="Изменить" title="Изменить">' + icon('edit') + '</button>' +
          '<button type="button" class="icon-btn icon-btn--danger" data-action="company-delete" data-id="' + utils.esc(company.id) + '" aria-label="Удалить" title="Удалить">' + icon('trash') + '</button>' +
        '</span></div>';
    }).join('');

    $('screen-companies').innerHTML =
      topbarHTML({ title: 'Компании', sub: 'Сохранённые составы игроков', back: { action: 'nav-home' } }) +
      '<div class="stack">' +
        (rows ? '<div class="list">' + rows + '</div>' : '<div class="empty"><span class="empty__icon">' + icon('people') + '</span>Компаний пока нет. Создайте первую!</div>') +
        '<button type="button" class="btn btn--primary btn--block" data-action="company-create">+ Создать компанию</button>' +
        '<p class="form-hint">В компании от 2 до 12 игроков. Порядок хода сохраняется. Удаление компании не влияет на уже начатую игру.</p>' +
      '</div>';
  }

  /** Создание или редактирование компании в модальном окне. */
  async function openCompanyEditor(companyId) {
    const company = companyId ? state.companies.find(function (c) { return c.id === companyId; }) : null;
    if (companyId && !company) { toast('Компания не найдена.', 'error'); return; }
    const draft = {
      name: company ? company.name : '',
      players: company
        ? company.players.map(function (p) { return { id: p.id, name: p.name }; })
        : [{ id: utils.uid(), name: '' }, { id: utils.uid(), name: '' }]
    };

    let rootRef = null;
    function readPlayers(root) {
      Array.prototype.forEach.call(root.querySelectorAll('[data-company-player]'), function (input) {
        const index = Number(input.dataset.companyPlayer);
        if (draft.players[index]) draft.players[index].name = input.value;
      });
    }
    function renderPlayers(root) {
      const list = root.querySelector('#company-players');
      if (!list) return;
      list.innerHTML = draft.players.map(function (player, index) {
        return '<div class="player-row">' +
          '<span class="player-row__num">' + (index + 1) + '</span>' +
          '<input class="input" data-company-player="' + index + '" value="' + utils.esc(player.name) + '" placeholder="Имя игрока" maxlength="40" autocomplete="off">' +
          '<button type="button" class="icon-btn" data-company-move="-1" data-index="' + index + '" aria-label="Выше"' + (index === 0 ? ' disabled' : '') + '>' + icon('arrowUp') + '</button>' +
          '<button type="button" class="icon-btn" data-company-move="1" data-index="' + index + '" aria-label="Ниже"' + (index === draft.players.length - 1 ? ' disabled' : '') + '>' + icon('arrowDown') + '</button>' +
          '<button type="button" class="icon-btn icon-btn--danger" data-company-remove="' + index + '" aria-label="Удалить"' + (draft.players.length <= 2 ? ' disabled' : '') + '>' + icon('close') + '</button>' +
          '</div>';
      }).join('');
      Array.prototype.forEach.call(list.querySelectorAll('[data-company-player]'), function (input) {
        input.addEventListener('input', function () {
          const index = Number(input.dataset.companyPlayer);
          if (draft.players[index]) draft.players[index].name = input.value;
        });
      });
      Array.prototype.forEach.call(list.querySelectorAll('[data-company-move]'), function (btn) {
        btn.addEventListener('click', function () {
          readPlayers(root);
          const index = Number(btn.dataset.index);
          const delta = Number(btn.dataset.companyMove);
          const target = index + delta;
          if (target < 0 || target >= draft.players.length) return;
          const tmp = draft.players[index];
          draft.players[index] = draft.players[target];
          draft.players[target] = tmp;
          renderPlayers(root);
        });
      });
      Array.prototype.forEach.call(list.querySelectorAll('[data-company-remove]'), function (btn) {
        btn.addEventListener('click', function () {
          readPlayers(root);
          if (draft.players.length <= 2) return;
          draft.players.splice(Number(btn.dataset.companyRemove), 1);
          renderPlayers(root);
        });
      });
    }

    await showModal({
      title: company ? 'Редактировать компанию' : 'Новая компания',
      body: '<div class="field"><label for="company-name-input">Название</label><input class="input" id="company-name-input" maxlength="60" value="' + utils.esc(draft.name) + '" placeholder="Например, Пятничная компания" autofocus></div>' +
        '<div class="field"><div class="row row--between"><span class="field__label">Игроки (2–12)</span><button type="button" class="btn btn--sm btn--ghost" id="company-add">+ Добавить</button></div>' +
        '<div id="company-players" class="player-list"></div></div>' +
        '<div class="form-error" id="company-error"></div>',
      actions: [
        { label: 'Отмена', value: 'cancel', className: 'btn--ghost' },
        {
          label: 'Сохранить', value: 'ok', className: 'btn--primary',
          onClick: function (root) {
            readPlayers(root);
            const name = root.querySelector('#company-name-input').value.trim();
            const error = root.querySelector('#company-error');
            if (!name) { error.textContent = 'Введите название компании.'; return false; }
            if (draft.players.length < 2 || draft.players.length > 12) {
              error.textContent = 'В компании должно быть от 2 до 12 игроков.';
              return false;
            }
            if (draft.players.some(function (p) { return !String(p.name || '').trim(); })) {
              error.textContent = 'Введите имена всех игроков.';
              return false;
            }
            const players = draft.players.map(function (p) {
              return { id: p.id || utils.uid(), name: String(p.name).trim() };
            });
            if (company) {
              company.name = name;
              company.players = players;
            } else {
              state.companies.push({ id: utils.uid(), name: name, players: players });
            }
            saveState();
            renderCompanies();
            toast(company ? 'Компания обновлена' : 'Компания создана', 'success');
            return true;
          }
        }
      ],
      onMount: function (root) {
        rootRef = root;
        renderPlayers(root);
        root.querySelector('#company-add').addEventListener('click', function () {
          readPlayers(root);
          if (draft.players.length >= 12) { toast('Максимум 12 игроков.', 'warning'); return; }
          draft.players.push({ id: utils.uid(), name: '' });
          renderPlayers(root);
        });
      }
    });
    if (rootRef && currentScreen === 'companies') renderCompanies();
  }

  /** Удаление компании. */
  async function deleteCompanyFlow(companyId) {
    const company = state.companies.find(function (c) { return c.id === companyId; });
    if (!company) return;
    const ok = await confirmDialog('Удалить компанию?', 'Компания «' + utils.esc(company.name) + '» будет удалена. Активная игра продолжится — состав игроков уже скопирован в сессию.', 'Удалить', true);
    if (!ok) return;
    state.companies = state.companies.filter(function (c) { return c.id !== company.id; });
    saveState();
    renderCompanies();
    toast('Компания удалена', 'success');
  }

  // ------------------------------------------------------------
  // Настройки приложения
  // ------------------------------------------------------------
  /** Отрисовывает настройки. */
  function renderSettings() {
    const used = mediaTotalSize(state.cards);
    const percent = Math.min(100, Math.round(used / MEDIA_LIMIT * 100));
    const over = used > MEDIA_LIMIT;
    const pointFields = DIFFICULTIES.map(function (difficulty) {
      return '<div class="field"><label for="setting-point-' + difficulty + '">' + utils.esc(DIFF_LABELS[difficulty]) + '</label>' +
        '<input class="input" id="setting-point-' + difficulty + '" type="number" inputmode="numeric" min="0" max="999999" step="1" data-setting-point="' + difficulty + '" value="' + state.settings.defaultPoints[difficulty] + '"></div>';
    }).join('');

    $('screen-settings').innerHTML =
      topbarHTML({ title: 'Настройки', sub: 'Значения по умолчанию и данные', back: { action: 'nav-home' } }) +
      '<div class="stack stack--lg">' +
        '<div class="stack">' +
          '<div class="section-title"><span>Очки по умолчанию</span></div>' +
          '<div class="form-grid form-grid--4">' + pointFields + '</div>' +
          '<p class="form-hint">Используются при создании новой игры.</p>' +
        '</div>' +
        '<div class="stack">' +
          '<div class="section-title"><span>Правила по умолчанию</span></div>' +
          '<label class="switch-row"><span class="switch-row__text"><span class="switch-row__title">Игрок не может выбирать «Правду» два своих хода подряд</span></span>' +
            '<span class="switch"><input type="checkbox" id="setting-rule-player"' + (state.settings.defaultRules.player ? ' checked' : '') + '><span class="switch__track"></span></span></label>' +
          '<label class="switch-row"><span class="switch-row__text"><span class="switch-row__title">В игре нельзя выбирать «Правду» два хода подряд</span></span>' +
            '<span class="switch"><input type="checkbox" id="setting-rule-global"' + (state.settings.defaultRules.global ? ' checked' : '') + '><span class="switch__track"></span></span></label>' +
          '<label class="switch-row"><span class="switch-row__text"><span class="switch-row__title">Разрешать универсальные карточки</span>' +
            '<span class="switch-row__sub">Могут выпасть при выборе «Правды» или «Действия»</span></span>' +
            '<span class="switch"><input type="checkbox" id="setting-allow-universal"' + (state.settings.defaultAllowUniversal ? ' checked' : '') + '><span class="switch__track"></span></span></label>' +
        '</div>' +
        '<div class="stack stack--sm">' +
          '<button type="button" class="btn btn--primary btn--block" data-action="settings-save">Сохранить настройки</button>' +
        '</div>' +
        '<div class="stack">' +
          '<div class="section-title"><span>Медиа</span></div>' +
          '<div class="card stack stack--sm">' +
            '<div class="row row--between"><span>Занято медиа</span><b>' + utils.formatBytes(used) + ' из 500 МБ</b></div>' +
            '<div class="media-meter"><div class="media-meter__fill' + (over ? ' media-meter__fill--warn' : '') + '" style="width:' + percent + '%"></div></div>' +
            (over ? '<p class="form-error">Превышен рекомендуемый порог 500 МБ. Добавление и импорт не блокируются, но устройство может работать медленнее.</p>' : '<p class="form-hint">Порог 500 МБ — предупреждение, а не жёсткий лимит.</p>') +
            '<button type="button" class="btn btn--ghost btn--block" data-action="cleanup-media">Очистить неиспользуемые медиафайлы</button>' +
          '</div>' +
        '</div>' +
        '<div class="stack">' +
          '<div class="section-title"><span>Экспорт и импорт</span></div>' +
          '<div class="row row--wrap">' +
            '<button type="button" class="btn btn--ghost grow" data-action="export-data">' + icon('download') + 'Экспорт JSON</button>' +
            '<button type="button" class="btn btn--ghost grow" data-action="import-data">' + icon('upload') + 'Импорт JSON</button>' +
          '</div>' +
          '<input type="file" id="import-file" accept=".json,application/json" hidden>' +
          '<p class="form-hint">Экспорт не включает активную игру и выключенные категории. Локальные медиа сохраняются в base64. При импорте можно объединить данные или заменить совпадающие id.</p>' +
        '</div>' +
        '<div class="stack">' +
          '<div class="section-title"><span>Опасная зона</span></div>' +
          '<button type="button" class="btn btn--danger btn--block" data-action="reset-all">Сбросить все данные</button>' +
          '<p class="form-hint">Будут удалены все категории, карточки, компании, настройки, медиафайлы и активная игра. Это действие необратимо.</p>' +
        '</div>' +
        '<div class="version-line">My Truth or Dare · версия ' + APP_VERSION + ' · schema_version ' + SCHEMA_VERSION + '</div>' +
      '</div>';
  }

  /** Сохраняет настройки приложения. */
  function saveSettings() {
    const points = {};
    Array.prototype.forEach.call(document.querySelectorAll('[data-setting-point]'), function (input) {
      const value = utils.clampInt(input.value, 0, 999999, 0);
      input.value = String(value);
      points[input.dataset.settingPoint] = value;
    });
    state.settings.defaultPoints = {
      easy: points.easy != null ? points.easy : 1,
      medium: points.medium != null ? points.medium : 2,
      hard: points.hard != null ? points.hard : 3,
      impossible: points.impossible != null ? points.impossible : 5
    };
    state.settings.defaultRules = {
      player: !!($('setting-rule-player') && $('setting-rule-player').checked),
      global: !!($('setting-rule-global') && $('setting-rule-global').checked)
    };
    state.settings.defaultAllowUniversal = !!($('setting-allow-universal') && $('setting-allow-universal').checked);
    saveState();
    renderSettings();
    toast('Настройки сохранены', 'success');
  }

  /** Экспорт данных в JSON-файл. */
  async function exportFlow() {
    const btn = document.querySelector('[data-action="export-data"]');
    if (btn) btn.disabled = true;
    try {
      const result = await exportData();
      utils.downloadJSON(result.data, utils.exportFilename());
      if (result.missing) {
        toast('Экспорт готов, но не найдено локальных файлов: ' + result.missing + '. Они не попали в архив.', 'warning', 5200);
      } else {
        toast('Экспорт готов: файл скачан.', 'success');
      }
    } catch (e) {
      console.error(e);
      toast('Не удалось экспортировать данные.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /** Открывает выбор файла импорта. */
  function importFlow() {
    const input = $('import-file');
    if (input) input.click();
  }

  /** Обрабатывает выбранный файл импорта. */
  async function handleImportFile(file) {
    if (!file) return;
    let data = null;
    try {
      const text = await readFileText(file);
      data = JSON.parse(text);
    } catch (e) {
      toast('Файл не является корректным JSON.', 'error');
      return;
    }
    const check = validateImport(data);
    if (!check.ok) { toast(check.error, 'error', 4500); return; }
    const mediaSize = importMediaSize(data);
    const cardsCount = (data.cards || []).length;
    const categoriesCount = (data.categories || []).length;
    const companiesCount = (data.companies || []).length;
    const warning = mediaSize > MEDIA_LIMIT
      ? '<p class="form-error">Внимание: локальные медиа в файле занимают примерно ' + utils.formatBytes(mediaSize) + ', это больше 500 МБ. Импорт не блокируется.</p>'
      : '';
    const choice = await showModal({
      title: 'Импорт данных',
      body: '<p>Файл содержит: категорий — ' + categoriesCount + ', карточек — ' + cardsCount + ', компаний — ' + companiesCount + '.</p>' +
        '<p>Локальные медиа: примерно ' + utils.formatBytes(mediaSize) + '.</p>' + warning +
        '<p><b>Объединить</b> — добавить новые id и пропустить совпадающие.<br><b>Заменить</b> — перезаписать совпадающие id и добавить остальные.</p>',
      actions: [
        { label: 'Отменить', value: 'cancel', className: 'btn--ghost' },
        { label: 'Объединить', value: 'merge', className: 'btn--ghost' },
        { label: 'Заменить', value: 'replace', className: 'btn--danger' }
      ]
    });
    if (choice !== 'merge' && choice !== 'replace') return;
    try {
      const counts = await importData(data, choice);
      if (currentScreen === 'settings') renderSettings();
      toast('Импорт завершён. Категорий: ' + counts.categories + ', карточек: ' + counts.cards + ', компаний: ' + counts.companies + ', медиа: ' + counts.media + '.', 'success', 5200);
    } catch (e) {
      console.error(e);
      toast('Не удалось импортировать данные.', 'error');
    }
  }

  /** Удаляет неиспользуемые медиафайлы. */
  async function cleanupMediaFlow() {
    try {
      const removed = await cleanupUnusedMedia();
      renderSettings();
      toast(removed ? 'Удалено неиспользуемых файлов: ' + removed : 'Неиспользуемых медиафайлов нет.', removed ? 'success' : 'info');
    } catch (e) {
      console.error(e);
      toast('Не удалось очистить медиа. IndexedDB недоступен.', 'error');
    }
  }

  /** Полный сброс данных приложения. */
  async function resetAllFlow() {
    const ok = await confirmDialog('Сбросить все данные?', 'Будут удалены все категории, карточки, компании, настройки, активная игра и медиафайлы. Это действие необратимо.', 'Сбросить всё', true);
    if (!ok) return;
    // Пока идёт сброс, state не должен сохраняться: иначе pagehide при reload
    // запишет старые данные обратно в localStorage.
    resetting = true;
    try {
      localStorage.removeItem(STORAGE_KEY);
      await idbDeleteDatabase();
    } catch (e) {
      console.warn('Ошибка при сбросе:', e);
    }
    location.reload();
  }

  // ------------------------------------------------------------
  // Восстановление сессии и инициализация
  // ------------------------------------------------------------
  /** Диалог восстановления активной сессии. */
  async function promptRestoreSession() {
    if (!hasActiveSession()) return;
    const session = state.activeSession;
    const player = session.players[session.currentIdx];
    const choice = await showModal({
      title: 'Есть незавершённая игра',
      dismissible: true,
      body: '<p>Ход игрока <b>' + utils.esc(player ? player.name : '—') + '</b>, круг ' + session.iteration + '. Игроков: ' + session.players.length + '.</p>' +
        '<p>«Начать новую» завершит текущую игру.</p>',
      actions: [
        { label: 'Отмена', value: 'cancel', className: 'btn--ghost' },
        { label: 'Начать новую', value: 'new', className: 'btn--danger' },
        { label: 'Продолжить игру', value: 'continue', className: 'btn--primary' }
      ]
    });
    if (choice === 'continue') {
      go('game');
    } else if (choice === 'new') {
      const ok = await confirmDialog('Начать новую игру?', 'Текущая активная игра будет завершена без сохранения результатов.', 'Начать новую', true);
      if (ok) {
        state.activeSession = null;
        lastResults = null;
        saveState();
        startSetup();
      }
    } else {
      go('home');
    }
  }

  /** Обработчик кнопки «Играть» на главной. */
  async function handleHomePlay() {
    if (hasActiveSession()) {
      await promptRestoreSession();
      return;
    }
    startSetup();
  }

  /** Привязывает глобальные обработчики событий. */
  function bindEvents() {
    document.addEventListener('click', function (event) {
      const el = event.target.closest('[data-action]');
      if (!el) return;
      const action = el.dataset.action;
      if (!action) return;
      event.preventDefault();
      switch (action) {
        case 'nav-home':
          go('home');
          break;
        case 'home-play':
          handleHomePlay();
          break;
        case 'nav-categories':
          go('categories');
          break;
        case 'nav-companies':
          go('companies');
          break;
        case 'nav-settings':
          go('settings');
          break;
        case 'setup-toggle-category': {
          if (!setup) return;
          const id = el.dataset.id;
          const index = setup.categoryIds.indexOf(id);
          if (index >= 0) setup.categoryIds.splice(index, 1);
          else setup.categoryIds.push(id);
          const on = setup.categoryIds.indexOf(id) >= 0;
          el.classList.toggle('select-card--on', on);
          el.setAttribute('aria-pressed', on ? 'true' : 'false');
          const counter = $('setup1-counter');
          if (counter) counter.textContent = setup.categoryIds.length + ' выбрано';
          const next = $('setup1-next');
          if (next) next.disabled = setup.categoryIds.length === 0;
          break;
        }
        case 'setup-next':
          if (setup && setup.categoryIds.length) go('setup2');
          else toast('Выберите хотя бы одну категорию.', 'warning');
          break;
        case 'setup-back':
          go('setup1');
          break;
        case 'setup-difficulty':
          if (!setup) return;
          syncSetup2FromDOM();
          setup.difficulty = el.dataset.value;
          renderSetup2();
          break;
        case 'player-add':
          if (!setup) return;
          syncSetup2FromDOM();
          if (setup.players.length >= 12) { toast('Максимум 12 игроков.', 'warning'); return; }
          setup.players.push({ id: utils.uid(), name: '' });
          renderSetup2();
          break;
        case 'player-remove':
          if (!setup) return;
          syncSetup2FromDOM();
          if (setup.players.length <= 2) { toast('Минимум 2 игрока.', 'warning'); return; }
          setup.players.splice(Number(el.dataset.index), 1);
          renderSetup2();
          break;
        case 'player-up':
        case 'player-down': {
          if (!setup) return;
          syncSetup2FromDOM();
          const index = Number(el.dataset.index);
          const target = action === 'player-up' ? index - 1 : index + 1;
          if (target < 0 || target >= setup.players.length) return;
          const tmp = setup.players[index];
          setup.players[index] = setup.players[target];
          setup.players[target] = tmp;
          renderSetup2();
          break;
        }
        case 'start-game':
          startGame();
          break;
        case 'choose-truth':
          chooseType('truth');
          break;
        case 'choose-action':
          chooseType('action');
          break;
        case 'resolve-done':
          resolveCard(true);
          break;
        case 'resolve-fail':
          resolveCard(false);
          break;
        case 'finish-game':
          finishGame();
          break;
        case 'results-again':
          playAgain();
          break;
        case 'results-home':
          lastResults = null;
          go('home');
          break;
        case 'open-category':
          openCategory(el.dataset.id);
          break;
        case 'category-create':
          createCategoryFlow();
          break;
        case 'category-rename':
          renameCategoryFlow();
          break;
        case 'category-delete':
          deleteCategoryFlow();
          break;
        case 'card-create':
          openCardEditor(null, currentCategoryId);
          break;
        case 'card-edit':
          openCardEditor(el.dataset.id, currentCategoryId);
          break;
        case 'card-view':
          showStockCardModal(el.dataset.id);
          break;
        case 'card-archive':
          toggleCardArchive(el.dataset.id);
          break;
        case 'card-delete':
          deleteCardFlow(el.dataset.id);
          break;
        case 'editor-type':
          setEditorType(el.dataset.value);
          break;
        case 'editor-difficulty':
          setEditorDifficulty(el.dataset.value);
          break;
        case 'editor-save':
          saveEditor();
          break;
        case 'editor-cancel':
          cancelEditor();
          break;
        case 'editor-delete':
          deleteEditorCard();
          break;
        case 'editor-add-link':
          addMediaLinkFlow();
          break;
        case 'editor-remove-media':
          removeEditorMedia(Number(el.dataset.index));
          break;
        case 'editor-preview-media':
          if (editor) openMediaViewer(editor.media, Number(el.dataset.index), 'Медиа карточки');
          break;
        case 'company-create':
          openCompanyEditor(null);
          break;
        case 'company-edit':
          openCompanyEditor(el.dataset.id);
          break;
        case 'company-delete':
          deleteCompanyFlow(el.dataset.id);
          break;
        case 'settings-save':
          saveSettings();
          break;
        case 'export-data':
          exportFlow();
          break;
        case 'import-data':
          importFlow();
          break;
        case 'cleanup-media':
          cleanupMediaFlow();
          break;
        case 'reset-all':
          resetAllFlow();
          break;
        case 'media-open': {
          const set = mediaSets.get(el.dataset.set);
          if (set) openMediaViewer(set.items, Number(el.dataset.index), set.title);
          break;
        }
        case 'media-close':
          closeMediaViewer();
          break;
        case 'media-prev':
          moveMediaViewer(-1);
          break;
        case 'media-next':
          moveMediaViewer(1);
          break;
        case 'media-external':
          openExternalMedia();
          break;
        case 'toggle-media-volume':
          toggleGameMediaVolume(el);
          break;
        default:
          break;
      }
    });

    document.addEventListener('change', async function (event) {
      const target = event.target;
      if (target.id === 'setup-company') {
        if (!setup) return;
        syncSetup2FromDOM();
        const id = target.value;
        if (id) {
          const company = state.companies.find(function (c) { return c.id === id; });
          if (company) {
            setup.companyId = company.id;
            setup.players = company.players.map(function (p) { return { id: p.id, name: p.name }; });
          }
        } else {
          setup.companyId = null;
          setup.players = [{ id: utils.uid(), name: '' }, { id: utils.uid(), name: '' }];
        }
        renderSetup2();
        return;
      }
      if (target.matches('[data-role="setup-rule"]')) {
        if (setup) setup.rules[target.dataset.rule] = target.checked;
        updateStartState();
        return;
      }
      if (target.matches('[data-role="setup-universal"]')) {
        if (setup) setup.allowUniversal = target.checked;
        updateStartState();
        return;
      }
      if (target.id === 'editor-file') {
        await handleEditorFiles(target.files);
        target.value = '';
        return;
      }
      if (target.id === 'import-file') {
        await handleImportFile(target.files && target.files[0]);
        target.value = '';
        return;
      }
      if (target.id === 'card-category' && editor) {
        editor.categoryId = target.value;
      }
      if (target.matches('[data-role="category-enabled"]')) {
        const category = state.categories.find(function (c) { return c.id === target.dataset.id; });
        if (!category) return;
        category.isDisabled = !target.checked;
        syncActiveSessionWithCategories();
        saveState();
        if (currentScreen === 'category') renderCategory();
        else if (currentScreen === 'categories') renderCategories();
        if (category.isDisabled) {
          toast('Категория «' + category.name + '» выключена. Её карточки не участвуют в игре и не попадут в экспорт.', 'info', 4200);
        } else {
          toast('Категория «' + category.name + '» включена.', 'success');
        }
        return;
      }
    });

    document.addEventListener('input', function (event) {
      const target = event.target;
      if (target.matches('[data-role="player-name"]')) {
        if (!setup) return;
        const index = Number(target.dataset.index);
        if (setup.players[index]) setup.players[index].name = target.value;
        updateStartState();
        return;
      }
      if (target.matches('[data-point]')) {
        if (!setup) return;
        setup.points[target.dataset.point] = utils.clampInt(target.value, 0, 999999, 0);
        updateStartState();
      }
    });

    document.addEventListener('keydown', function (event) {
      if (!activeMediaViewer) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        // Просмотрщик открывается поверх модальных окон: Escape должен
        // закрыть только его, а не модалку под ним.
        event.stopImmediatePropagation();
        closeMediaViewer();
        return;
      }
      if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopImmediatePropagation(); moveMediaViewer(-1); return; }
      if (event.key === 'ArrowRight') { event.preventDefault(); event.stopImmediatePropagation(); moveMediaViewer(1); }
    });

    window.addEventListener('pagehide', function () {
      if (state && !resetting) saveState();
    });

    // Синхронизация между вкладками: у каждой вкладки своя копия state в памяти.
    // Если в другой вкладке данные изменились (включили/выключили категорию,
    // импорт, сброс), подхватываем новое состояние — иначе экспорт возьмёт
    // устаревшую копию, а pagehide затрёт чужие правки.
    window.addEventListener('storage', function (event) {
      // localStorage.clear() или сброс данных в другой вкладке — перезагружаемся.
      if (event.key === null || (event.key === STORAGE_KEY && event.newValue === null)) {
        if (!resetting) location.reload();
        return;
      }
      if (event.key !== STORAGE_KEY || resetting) return;
      let parsed = null;
      try { parsed = JSON.parse(event.newValue); } catch (e) { return; }
      if (!parsed || typeof parsed !== 'object') return;
      state = migrateState(parsed);
      ensureStock(state);
      // Редактор не перерисовываем, чтобы не сбить ввод черновика.
      if (currentScreen !== 'editor') renderScreen(currentScreen);
    });
  }

  /** Инициализация приложения. */
  function init() {
    state = loadState();
    bindEvents();
    renderHome();
    showScreen('home');
    if (TEST_MODE) {
      hideSplash();
      return;
    }
    setTimeout(function () {
      hideSplash();
      if (hasActiveSession()) promptRestoreSession();
    }, 650);
  }

  // ------------------------------------------------------------
  // Публичный namespace и тестовый API
  // ------------------------------------------------------------
  MTD.engine = engine;
  MTD.utils = utils;
  MTD.store = {
    loadState: loadState,
    saveState: saveState,
    getState: getState,
    setState: setState,
    defaultState: defaultState,
    ensureStock: ensureStock,
    migrateState: migrateState,
    normalizeActiveSession: normalizeActiveSession,
    idbPutMedia: idbPutMedia,
    idbGetMedia: idbGetMedia,
    idbDeleteMedia: idbDeleteMedia,
    idbMediaKeys: idbMediaKeys,
    idbDeleteDatabase: idbDeleteDatabase,
    deleteLocalMedia: deleteLocalMedia,
    cleanupUnusedMedia: cleanupUnusedMedia,
    mediaTotalSize: mediaTotalSize,
    usedMediaKeys: usedMediaKeys
  };
  MTD.io = {
    exportData: exportData,
    importData: importData,
    validateImport: validateImport,
    importMediaSize: importMediaSize,
    base64ToBlob: base64ToBlob,
    blobToBase64: blobToBase64,
    readFileText: readFileText
  };
  MTD.ui = {
    go: go,
    showScreen: showScreen,
    renderHome: renderHome,
    renderCategories: renderCategories,
    renderCategory: renderCategory,
    renderCompanies: renderCompanies,
    renderSettings: renderSettings,
    toast: toast,
    showModal: showModal,
    confirmDialog: confirmDialog,
    openCardEditor: openCardEditor,
    showStockCardModal: showStockCardModal,
    openMediaViewer: openMediaViewer,
    closeMediaViewer: closeMediaViewer,
    resetOverlays: resetOverlays,
    promptRestoreSession: promptRestoreSession
  };
  MTD.app = {
    startSetup: startSetup,
    startGame: startGame,
    finishSession: finishSession,
    playAgain: playAgain,
    chooseType: chooseType,
    resolveCard: resolveCard
  };

  init();
})();
