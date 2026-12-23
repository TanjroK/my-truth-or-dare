/* ============================================================
   tests.js — приёмочные тесты My Truth or Dare.
   Загружается только при открытии index.html?test=1.
   Тесты не должны разрушать пользовательские данные: состояние
   и localStorage снимаются в начале и восстанавливаются в конце.
   ============================================================ */
(function () {
  'use strict';

  const MTD = window.MTD;
  const STORAGE_KEY = 'mtd-app-v1';
  const tests = [];
  let panelResults = [];

  if (!MTD || !MTD.engine || !MTD.store || !MTD.io) {
    const panel = document.getElementById('test-panel');
    if (panel) {
      panel.hidden = false;
      panel.textContent = 'MTD не инициализирован — проверьте app.js и data.js.';
    }
    return;
  }

  const engine = MTD.engine;
  const utils = MTD.utils;
  const store = MTD.store;
  const io = MTD.io;
  const ui = MTD.ui;

  // ---------- Мини-фреймворк ----------
  function test(name, fn) { tests.push({ name: name, fn: fn }); }

  function assert(condition, message) {
    if (!condition) throw new Error(message || 'Утверждение не выполнено.');
  }

  function assertEqual(actual, expected, message) {
    if (actual !== expected) {
      throw new Error((message || 'Значения не равны.') + ' Ожидалось: ' + JSON.stringify(expected) + ', получено: ' + JSON.stringify(actual) + '.');
    }
  }

  function assertClose(actual, expected, epsilon, message) {
    if (!(Math.abs(actual - expected) <= epsilon)) {
      throw new Error((message || 'Значение вне допуска.') + ' Ожидалось: ' + expected + ' ± ' + epsilon + ', получено: ' + actual + '.');
    }
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function unique(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function makeRng(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function readBlobText(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(reader.error || new Error('Ошибка чтения Blob')); };
      reader.readAsText(blob);
    });
  }

  function findCard(predicate) {
    return store.getState().cards.find(predicate);
  }

  function firstStockCategory() {
    return store.getState().categories.find(function (c) { return c.isStock; });
  }

  // ---------- 1. Хранилище и стоковые данные ----------
  test('Хранилище: ключ mtd-app-v1, версия и стоковые данные', function () {
    const st = store.getState();
    assert(st && typeof st === 'object', 'Состояние не загружено.');
    assertEqual(st.version, 1, 'Версия схемы состояния должна быть 1.');
    assert(localStorage.getItem(STORAGE_KEY) !== null, 'localStorage не содержит ключ mtd-app-v1.');
    assert(st.categories.length >= 4, 'Должны быть стоковые категории.');
    assert(st.cards.length >= 80, 'Должно быть не менее 80 стоковых карточек.');
    st.categories.forEach(function (cat) {
      assert(typeof cat.id === 'string' && cat.id, 'У категории должен быть строковый id.');
      assert(typeof cat.name === 'string' && cat.name, 'У категории должно быть имя.');
    });
    st.cards.forEach(function (card) {
      assert(st.categories.some(function (c) { return c.id === card.categoryId; }), 'Карточка ссылается на несуществующую категорию: ' + card.id);
      assert(utils.isType(card.type), 'Некорректный тип карточки: ' + card.id);
      assert(utils.isDifficulty(card.difficulty), 'Некорректная сложность карточки: ' + card.id);
      assert(typeof card.text === 'string' && card.text.length > 0, 'Пустой текст карточки: ' + card.id);
    });
    const stockCards = st.cards.filter(function (c) { return c.isStock; });
    assert(stockCards.length >= 80, 'Ожидалось не менее 80 стоковых карточек.');
    assert(st.settings && st.settings.defaultPoints && st.settings.defaultRules, 'Настройки по умолчанию отсутствуют.');
  });

  // ---------- 2. Защита стоковых сущностей ----------
  test('Стоковые сущности защищены от изменения и удаления', async function () {
    const st = store.getState();
    const stockCat = firstStockCategory();
    const stockCard = findCard(function (c) { return c.isStock; });
    assert(stockCat && stockCard, 'Стоковые данные не найдены.');
    assertEqual(engine.canEditCard(stockCard), false, 'Стоковую карточку нельзя редактировать.');
    assertEqual(engine.canDeleteCard(stockCard), false, 'Стоковую карточку нельзя удалять.');
    assertEqual(engine.canDeleteCategory(stockCat), false, 'Стоковую категорию нельзя удалять.');

    const rejected = engine.deleteCategoryWithTransfer(st, stockCat.id, st.categories.find(function (c) { return c.id !== stockCat.id; }).id, []);
    assertEqual(rejected.ok, false, 'Удаление стоковой категории должно быть отклонено.');

    // Даже если стоковая карточка оказалась в пользовательской категории
    // (например, после импорта), она переносится, а не удаляется.
    const custom = { id: unique('test-cat'), name: 'Временная', isStock: false };
    const target = firstStockCategory();
    const strandedStock = utils.clone(stockCard);
    strandedStock.id = unique('test-stock-card');
    strandedStock.categoryId = custom.id;
    strandedStock.isStock = true;
    const userCard = {
      id: unique('test-user-card'), categoryId: custom.id, type: 'truth', difficulty: 'easy',
      text: 'Пользовательская карточка', timer: null, media: [], isStock: false, isArchived: false
    };
    const draft = utils.clone(st);
    draft.categories.push(custom);
    draft.cards.push(strandedStock, userCard);

    const result = engine.deleteCategoryWithTransfer(draft, custom.id, target.id, []);
    assertEqual(result.ok, true, 'Удаление пользовательской категории должно пройти.');
    assertEqual(result.movedCount, 1, 'Стоковая карточка должна быть перенесена.');
    assertEqual(result.deletedCount, 1, 'Пользовательская карточка без отметки должна быть удалена.');
    assert(result.state.cards.some(function (c) { return c.id === strandedStock.id && c.categoryId === target.id; }), 'Стоковая карточка не найдена в целевой категории.');
    assert(!result.state.cards.some(function (c) { return c.id === userCard.id; }), 'Неотмеченная пользовательская карточка должна быть удалена.');

    // ensureStock возвращает неизменные поля, если их подменили в состоянии.
    const tampered = utils.clone(st);
    const tamperedCat = tampered.categories.find(function (c) { return c.id === stockCat.id; });
    tamperedCat.name = 'Подменённое название';
    tamperedCat.isStock = false;
    const tamperedCard = tampered.cards.find(function (c) { return c.id === stockCard.id; });
    const originalArchived = tamperedCard.isArchived;
    tamperedCard.text = 'Подменённый текст';
    tamperedCard.type = stockCard.type === 'truth' ? 'action' : 'truth';
    tamperedCard.isStock = false;
    tamperedCard.isArchived = !originalArchived;
    tamperedCard.media = [{ kind: 'image', source: 'link', uri: 'https://example.com/fake.jpg', name: 'fake', size: 0, mimeType: '' }];
    assertEqual(store.ensureStock(tampered), true, 'ensureStock должен сообщить об исправлении.');
    const repairedCat = tampered.categories.find(function (c) { return c.id === stockCat.id; });
    const repairedCard = tampered.cards.find(function (c) { return c.id === stockCard.id; });
    assertEqual(repairedCat.name, stockCat.name, 'Имя стоковой категории должно восстановиться.');
    assertEqual(repairedCat.isStock, true, 'Флаг стоковой категории должен восстановиться.');
    assertEqual(repairedCard.text, stockCard.text, 'Текст стоковой карточки должен восстановиться.');
    assertEqual(repairedCard.type, stockCard.type, 'Тип стоковой карточки должен восстановиться.');
    assertEqual(repairedCard.isStock, true, 'Флаг стоковой карточки должен восстановиться.');
    assertEqual(repairedCard.isArchived, !originalArchived, 'Пользовательское скрытие стоковой карточки сохраняется.');
    assertEqual(repairedCard.media.length, 0, 'Медиа стоковой карточки должно быть очищено.');

    // Вредоносный импорт с режимом replace не может перезаписать стоковые сущности
    // и не может назначить пользовательской сущности флаг is_stock.
    const original = utils.clone(store.getState());
    const rawBefore = localStorage.getItem(STORAGE_KEY);
    try {
      store.setState(utils.clone(original));
      const counts = await io.importData({
        schema_version: 1,
        categories: [{ id: stockCat.id, name: 'Захваченная категория', is_stock: false }],
        cards: [{
          id: stockCard.id, category_id: stockCat.id, type: 'action', difficulty: 'hard',
          text: 'Захваченный текст', is_stock: false, timer_seconds: 30,
          media: [{ kind: 'link', source: 'link', uri: 'https://example.com/fake.jpg', name: 'fake' }]
        }],
        companies: []
      }, 'replace');
      assertEqual(counts.categories, 0, 'Стоковая категория не должна считаться заменённой.');
      assertEqual(counts.cards, 0, 'Стоковая карточка не должна считаться заменённой.');
      assertEqual(counts.media, 0, 'Медиа отклонённой стоковой карточки не должно импортироваться.');
      const after = store.getState();
      const catAfter = after.categories.find(function (c) { return c.id === stockCat.id; });
      const cardAfter = after.cards.find(function (c) { return c.id === stockCard.id; });
      assertEqual(catAfter.name, stockCat.name, 'Импорт не должен переименовывать стоковую категорию.');
      assertEqual(catAfter.isStock, true, 'Импорт не должен снимать защиту стоковой категории.');
      assertEqual(cardAfter.text, stockCard.text, 'Импорт не должен менять текст стоковой карточки.');
      assertEqual(cardAfter.type, stockCard.type, 'Импорт не должен менять тип стоковой карточки.');
      assertEqual(cardAfter.categoryId, stockCard.categoryId, 'Импорт не должен переносить стоковую карточку.');
      assertEqual(cardAfter.isStock, true, 'Импорт не должен снимать защиту стоковой карточки.');

      const fakeName = unique('Псевдосток');
      await io.importData({
        schema_version: 1,
        categories: [{ id: unique('fake-stock-cat'), name: fakeName, is_stock: true }],
        cards: [],
        companies: []
      }, 'merge');
      const fakeCat = store.getState().categories.find(function (c) { return c.name === fakeName; });
      assert(fakeCat, 'Пользовательская категория из импорта должна добавиться.');
      assertEqual(fakeCat.isStock, false, 'Импорт не может создать стоковую категорию.');
    } finally {
      store.setState(original);
      if (rawBefore === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, rawBefore);
    }
  });

  // ---------- 3. Удаление категории с переносом ----------
  test('Удаление категории с переносом карточек и правкой сессии', function () {
    const st = utils.clone(store.getState());
    const source = { id: unique('test-src-cat'), name: 'Источник', isStock: false };
    const target = st.categories.find(function (c) { return c.isStock; });
    const keepCard = {
      id: unique('test-keep'), categoryId: source.id, type: 'truth', difficulty: 'medium',
      text: 'Оставить и перенести', timer: null, media: [], isStock: false, isArchived: false
    };
    const dropCard = {
      id: unique('test-drop'), categoryId: source.id, type: 'action', difficulty: 'hard',
      text: 'Удалить', timer: 15, media: [], isStock: false, isArchived: false
    };
    st.categories.push(source);
    st.cards.push(keepCard, dropCard);
    st.activeSession = engine.createSession({
      categoryIds: [source.id],
      difficulty: 'medium',
      allowUniversal: true,
      rules: { player: false, global: false },
      points: { easy: 1, medium: 2, hard: 3, impossible: 5 },
      players: [{ id: 'p1', name: 'Аня' }, { id: 'p2', name: 'Боря' }]
    });
    st.activeSession.currentCardId = dropCard.id;
    st.activeSession.currentChosenType = 'action';

    const result = engine.deleteCategoryWithTransfer(st, source.id, target.id, [keepCard.id]);
    assertEqual(result.ok, true, 'Операция удаления должна завершиться успешно.');
    assertEqual(result.movedCount, 1, 'Должна перенестись одна карточка.');
    assertEqual(result.deletedCount, 1, 'Должна удалиться одна карточка.');
    assert(!result.state.categories.some(function (c) { return c.id === source.id; }), 'Исходная категория осталась.');
    const moved = result.state.cards.find(function (c) { return c.id === keepCard.id; });
    assert(moved && moved.categoryId === target.id, 'Отмеченная карточка не перенесена.');
    assert(!result.state.cards.some(function (c) { return c.id === dropCard.id; }), 'Неотмеченная карточка осталась.');
    assert(result.state.activeSession.categoryIds.indexOf(source.id) === -1, 'Сессия всё ещё ссылается на удалённую категорию.');
    assertEqual(result.state.activeSession.currentCardId, null, 'Текущая удалённая карточка должна быть сброшена.');
  });

  // ---------- 4. Веса и выбор сложности ----------
  test('Веса сложностей, нормализация и выбор сложности', function () {
    const all = ['easy', 'medium', 'hard', 'impossible'];
    const weights = engine.normalizedWeights('easy', all);
    const sum = weights.reduce(function (s, w) { return s + w.weight; }, 0);
    assertClose(sum, 1, 1e-9, 'Сумма нормализованных весов должна быть 1.');
    assertClose(weights.find(function (w) { return w.difficulty === 'easy'; }).weight, 0.65, 1e-9, 'Вес лёгкой сложности.');
    assertClose(weights.find(function (w) { return w.difficulty === 'medium'; }).weight, 0.25, 1e-9, 'Вес средней сложности.');
    assertClose(weights.find(function (w) { return w.difficulty === 'hard'; }).weight, 0.10, 1e-9, 'Вес сложной сложности.');
    assert(!weights.some(function (w) { return w.difficulty === 'impossible'; }), 'Невозможная сложность имеет нулевой вес для лёгкой игры.');

    const restricted = engine.normalizedWeights('hard', ['easy', 'hard']);
    assertEqual(restricted.length, 2, 'Должны остаться только доступные сложности.');
    assertClose(restricted.reduce(function (s, w) { return s + w.weight; }, 0), 1, 1e-9, 'Сумма весов после фильтрации.');

    assertEqual(engine.normalizedWeights('easy', ['impossible']).length, 0, 'Все доступные веса нулевые — список пуст.');
    assertEqual(engine.pickDifficulty('easy', ['impossible'], function () { return 0.5; }), 'impossible', 'Должен сработать равновероятный фолбэк.');

    const rng = makeRng(20261112);
    const counts = { easy: 0, medium: 0, hard: 0, impossible: 0 };
    const iterations = 20000;
    for (let i = 0; i < iterations; i++) counts[engine.pickDifficulty('medium', all, rng)]++;
    assertClose(counts.easy / iterations, 0.35, 0.02, 'Доля лёгких карточек для средней игры.');
    assertClose(counts.medium / iterations, 0.40, 0.02, 'Доля средних карточек для средней игры.');
    assertClose(counts.hard / iterations, 0.20, 0.02, 'Доля сложных карточек для средней игры.');
    assertClose(counts.impossible / iterations, 0.05, 0.015, 'Доля невозможных карточек для средней игры.');
  });

  // ---------- 5. Выдача карточек ----------
  test('Выдача карточек без повторов и перезапуск колоды', function () {
    const st = store.getState();
    const session = engine.createSession({
      categoryIds: ['stock-cat-party'],
      difficulty: 'easy',
      allowUniversal: true,
      rules: { player: false, global: false },
      points: { easy: 1, medium: 2, hard: 3, impossible: 5 },
      players: [{ id: 'p1', name: 'Аня' }, { id: 'p2', name: 'Боря' }]
    });
    const rng = makeRng(77);
    const seen = new Set();
    for (let i = 0; i < 20; i++) {
      const result = engine.drawCard(st.cards, session, i % 2 === 0 ? 'truth' : 'action', rng);
      assert(result && result.card, 'Карточка не выдана на шаге ' + i + '.');
      assert(!seen.has(result.card.id), 'Карточка повторилась до перезапуска колоды: ' + result.card.id);
      seen.add(result.card.id);
      assertEqual(result.card.categoryId, 'stock-cat-party', 'Основной пул должен браться из выбранной категории.');
    }
    assertEqual(seen.size, 20, 'Все 20 карточек категории должны быть выданы.');
    assertEqual(session.usedCardIds.length, 20, 'Все выданные id должны попасть в usedCardIds.');

    engine.restartDeck(session);
    assertEqual(session.usedCardIds.length, 0, 'Перезапуск колоды очищает usedCardIds.');
    assertEqual(session.iteration, 2, 'Перезапуск увеличивает итерацию.');

    const again = engine.drawCard(st.cards, session, 'truth', rng);
    assert(again && seen.has(again.card.id), 'После перезапуска карточки снова доступны.');
    assertEqual(engine.drawCard([], session, 'truth', rng), null, 'Пустой список карточек должен давать null.');
  });

  // ---------- 6. Универсальные карточки и фолбэк ----------
  test('Универсальные карточки, архив и фолбэк категорий', function () {
    const st = store.getState();
    const session = engine.createSession({
      categoryIds: ['stock-cat-party'],
      difficulty: 'easy',
      allowUniversal: false,
      rules: { player: false, global: false },
      points: { easy: 1, medium: 2, hard: 3, impossible: 5 },
      players: [{ id: 'p1', name: 'Аня' }, { id: 'p2', name: 'Боря' }]
    });
    const withoutUniversal = engine.eligiblePool(st.cards, session, 'truth', ['stock-cat-party']);
    assert(withoutUniversal.length > 0, 'Пул правды не должен быть пустым.');
    assert(withoutUniversal.every(function (c) { return c.type === 'truth'; }), 'Без разрешения универсальные карточки не попадают в пул.');

    session.allowUniversal = true;
    const withUniversal = engine.eligiblePool(st.cards, session, 'truth', ['stock-cat-party']);
    assert(withUniversal.some(function (c) { return c.type === 'universal'; }), 'Универсальная карточка должна попадать в пул.');

    const archived = st.cards.find(function (c) { return c.categoryId === 'stock-cat-party' && c.type === 'truth'; });
    const cardsWithArchived = st.cards.map(function (c) {
      return c.id === archived.id ? Object.assign({}, c, { isArchived: true }) : c;
    });
    const archivedPool = engine.eligiblePool(cardsWithArchived, session, 'truth', ['stock-cat-party']);
    assert(!archivedPool.some(function (c) { return c.id === archived.id; }), 'Скрытая карточка не должна попадать в пул.');

    session.categoryIds = ['missing-category'];
    const fallback = engine.poolForDraw(st.cards, session, 'truth');
    assertEqual(fallback.fallback, true, 'При пустом основном пуле должен включиться фолбэк.');
    assert(fallback.cards.length > 0, 'Фолбэк должен найти карточки в других категориях.');
  });

  // ---------- 7. Правила двух правд ----------
  test('Правила «две правды подряд» для игрока и всей игры', function () {
    const st = store.getState();
    const session = engine.createSession({
      categoryIds: ['stock-cat-party'],
      difficulty: 'easy',
      allowUniversal: true,
      rules: { player: false, global: true },
      points: { easy: 1, medium: 2, hard: 3, impossible: 5 },
      players: [{ id: 'p1', name: 'Аня' }, { id: 'p2', name: 'Боря' }]
    });
    session.turns.push({ playerId: 'p1', playerName: 'Аня', cardId: 'x', cardText: 'x', chosenType: 'truth', difficulty: 'easy', points: 1, completed: true, iteration: 1 });
    const globalReason = engine.truthBlockReason(session, 'p2');
    assert(globalReason.length > 0, 'Глобальное правило должно блокировать правду.');
    const globalCheck = engine.canChooseType(st.cards, session, 'p2', 'truth');
    assertEqual(globalCheck.allowed, false, 'Правда должна быть недоступна при глобальном правиле.');
    assertEqual(engine.canChooseType(st.cards, session, 'p2', 'action').allowed, true, 'Действие должно оставаться доступным.');

    session.rules = { player: true, global: false };
    assert(engine.truthBlockReason(session, 'p1').length > 0, 'Игрок не может выбрать правду два своих хода подряд.');
    assertEqual(engine.truthBlockReason(session, 'p2'), '', 'Другой игрок не ограничен правилом игрока.');
    assertEqual(engine.canChooseType(st.cards, session, 'p1', 'truth').allowed, false, 'Правда для игрока должна быть заблокирована.');

    session.rules = { player: false, global: false };
    assertEqual(engine.truthBlockReason(session, 'p1'), '', 'Без правил правда разрешена.');
  });

  // ---------- 8. Тупик ----------
  test('Определение тупика и причины блокировки выбора', function () {
    const st = store.getState();
    const session = engine.createSession({
      categoryIds: ['stock-cat-party'],
      difficulty: 'easy',
      allowUniversal: true,
      rules: { player: false, global: false },
      points: { easy: 1, medium: 2, hard: 3, impossible: 5 },
      players: [{ id: 'p1', name: 'Аня' }, { id: 'p2', name: 'Боря' }]
    });
    const allArchived = st.cards.map(function (c) { return Object.assign({}, c, { isArchived: true }); });
    assertEqual(engine.isDeadlocked(allArchived, session, 'p1'), true, 'При отсутствии карточек должен быть тупик.');
    assertEqual(engine.canChooseType(allArchived, session, 'p1', 'truth').allowed, false, 'Правда недоступна без карточек.');
    assertEqual(engine.canChooseType(allArchived, session, 'p1', 'action').allowed, false, 'Действие недоступно без карточек.');

    const truthOnly = st.cards.map(function (c) { return Object.assign({}, c, { isArchived: c.type !== 'truth' }); });
    assertEqual(engine.isDeadlocked(truthOnly, session, 'p1'), false, 'При наличии правды тупика нет.');
    assertEqual(engine.canChooseType(truthOnly, session, 'p1', 'action').allowed, false, 'Действие должно быть заблокировано.');
    assert(engine.canChooseType(truthOnly, session, 'p1', 'action').reason.length > 0, 'Должна быть указана причина блокировки.');

    const empty = engine.createSession({
      categoryIds: [], difficulty: 'easy', allowUniversal: false,
      rules: { player: false, global: false }, points: { easy: 1, medium: 2, hard: 3, impossible: 5 },
      players: [{ id: 'p1', name: 'Аня' }, { id: 'p2', name: 'Боря' }]
    });
    assertEqual(engine.isDeadlocked([], empty, 'p1'), true, 'Пустая колода — тупик.');
  });

  // ---------- 9. Очки и переход хода ----------
  test('Очки, статистика и переход хода', function () {
    const st = store.getState();
    const easyCard = findCard(function (c) { return c.type === 'truth' && c.difficulty === 'easy'; });
    const mediumCard = findCard(function (c) { return c.type === 'action' && c.difficulty === 'medium'; });
    const session = engine.createSession({
      categoryIds: ['stock-cat-party'],
      difficulty: 'easy',
      allowUniversal: true,
      rules: { player: false, global: false },
      points: { easy: 1, medium: 2, hard: 3, impossible: 5 },
      players: [{ id: 'p1', name: 'Аня' }, { id: 'p2', name: 'Боря' }]
    });
    assertEqual(engine.computeDelta(session, 'hard', true), 3, 'Выполненная сложная карточка даёт +3.');
    assertEqual(engine.computeDelta(session, 'hard', false), -3, 'Проваленная сложная карточка даёт −3.');

    session.currentCardId = easyCard.id;
    session.currentChosenType = 'truth';
    const first = engine.resolveCurrentCard(session, st.cards, true);
    assert(first && first.card.id === easyCard.id, 'Результат первой карточки не найден.');
    assertEqual(first.delta, 1, 'Очки за лёгкую правду.');
    assertEqual(session.players[0].score, 1, 'Счёт первого игрока.');
    assertEqual(session.players[0].completed, 1, 'Выполнено у первого игрока.');
    assertEqual(session.turns.length, 1, 'Ход должен быть записан.');
    assertEqual(session.turns[0].difficulty, 'easy', 'В ходе сохраняется фактическая сложность.');
    assertEqual(session.currentIdx, 1, 'Ход переходит следующему игроку.');
    assertEqual(session.currentCardId, null, 'Текущая карточка сбрасывается.');

    session.currentCardId = mediumCard.id;
    session.currentChosenType = 'action';
    const second = engine.resolveCurrentCard(session, st.cards, false);
    assert(second, 'Результат второй карточки не найден.');
    assertEqual(session.players[1].score, -2, 'Счёт второго игрока после провала.');
    assertEqual(session.players[1].failed, 1, 'Провалов у второго игрока.');
    assertEqual(session.currentIdx, 0, 'Ход возвращается первому игроку.');
    assertEqual(engine.difficultyStats(session, 'p1').easy.completed, 1, 'Статистика по сложностям.');
    assertEqual(engine.uncompletedTurns(session).length, 1, 'Один невыполненный ход.');
  });

  // ---------- 10. Нормализация и восстановление сессии ----------
  test('Нормализация и восстановление активной сессии', function () {
    const original = utils.clone(store.getState());
    const rawBefore = localStorage.getItem(STORAGE_KEY);
    try {
      const invalid = utils.clone(original);
      invalid.activeSession = {
        status: 'active',
        players: [{ name: 'Один' }],
        categoryIds: [],
        turns: []
      };
      assertEqual(store.migrateState(invalid).activeSession, null, 'Сессия с одним игроком должна быть отброшена.');

      const draft = utils.clone(original);
      const validCat = draft.categories[0].id;
      const knownCard = draft.cards[0];
      draft.activeSession = {
        id: 'test-session',
        status: 'active',
        categoryIds: [validCat, 'missing-category'],
        difficulty: 'hard',
        allowUniversal: true,
        rules: { player: true, global: false },
        points: { easy: 2, medium: 4, hard: 6, impossible: 8 },
        players: [
          { id: 'p1', name: 'Аня', score: 10, completed: 2, failed: 1 },
          { id: 'p2', name: 'Боря', score: -2, completed: 0, failed: 1 }
        ],
        currentIdx: 99,
        iteration: 0,
        usedCardIds: [knownCard.id, 'missing-card'],
        lastGlobalType: 'truth',
        currentCardId: 'missing-card',
        currentChosenType: 'action',
        turns: [
          { playerId: 'p1', playerName: 'Аня', cardId: knownCard.id, cardText: 'Текст', chosenType: 'action', difficulty: 'hard', points: 6, completed: true, iteration: 1 },
          { broken: true }
        ]
      };
      const normalized = store.migrateState(draft).activeSession;
      assert(normalized, 'Корректная сессия должна сохраниться.');
      assertEqual(normalized.players.length, 2, 'Игроки должны сохраниться.');
      assert(normalized.categoryIds.indexOf(validCat) !== -1, 'Существующая категория должна остаться.');
      assert(normalized.categoryIds.indexOf('missing-category') === -1, 'Несуществующая категория должна быть удалена.');
      assertEqual(normalized.currentIdx, 1, 'currentIdx должен быть приведён к диапазону.');
      assertEqual(normalized.iteration, 1, 'Итерация должна быть не меньше 1.');
      assertEqual(normalized.usedCardIds.length, 1, 'Неизвестные usedCardIds должны быть удалены.');
      assertEqual(normalized.usedCardIds[0], knownCard.id, 'Известный usedCardId должен остаться.');
      assertEqual(normalized.currentCardId, null, 'Несуществующая текущая карточка должна быть сброшена.');
      assertEqual(normalized.turns.length, 1, 'Повреждённые ходы должны быть удалены.');
      assertEqual(normalized.points.hard, 6, 'Очки за сложность должны сохраниться.');

      localStorage.setItem(STORAGE_KEY, JSON.stringify(store.migrateState(draft)));
      const loaded = store.loadState();
      assert(loaded.activeSession && loaded.activeSession.id === 'test-session', 'Сессия должна восстанавливаться из localStorage.');
      assertEqual(loaded.activeSession.players.length, 2, 'Игроки должны восстанавливаться.');
    } finally {
      store.setState(original);
      if (rawBefore === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, rawBefore);
    }
  });

  // ---------- 11. Медиа и импорт/экспорт ----------
  test('Медиа: base64, IndexedDB и импорт/экспорт', async function () {
    const original = utils.clone(store.getState());
    const rawBefore = localStorage.getItem(STORAGE_KEY);
    const testCardId = unique('test-card');
    const sourceKey = unique('test-media');
    const importedKeys = [];
    const blob = new Blob(['hello мир'], { type: 'text/plain' });
    try {
      const base64 = await io.blobToBase64(blob);
      const decoded = io.base64ToBlob(base64, 'text/plain');
      assertEqual(await readBlobText(decoded), 'hello мир', 'base64 → Blob должен сохранять содержимое.');

      assertEqual(io.validateImport(null).ok, false, 'null не должен проходить валидацию.');
      assertEqual(io.validateImport({ schema_version: 999, categories: [], cards: [], companies: [] }).ok, false, 'Более новая версия схемы должна отклоняться.');
      assertEqual(io.validateImport({ schema_version: 1, categories: {}, cards: [], companies: [] }).ok, false, 'Неверные типы массивов должны отклоняться.');

      await store.idbPutMedia(sourceKey, blob);
      const testCard = {
        id: testCardId,
        categoryId: 'stock-cat-party',
        type: 'truth',
        difficulty: 'easy',
        text: 'Карточка с медиа',
        timer: null,
        media: [{
          kind: 'image', source: 'local', uri: 'local:' + sourceKey,
          name: 'test.txt', size: blob.size, mimeType: 'text/plain'
        }],
        isStock: false,
        isArchived: false
      };

      // Экспорт: временно убираем пользовательские медиа из копии состояния,
      // чтобы тест не сериализовал большие файлы и не зависел от них.
      const exportState = utils.clone(original);
      exportState.cards = exportState.cards.map(function (card) {
        return Object.assign({}, card, { media: [] });
      });
      exportState.cards.push(testCard);
      store.setState(exportState);
      const exported = await io.exportData();
      assertEqual(exported.missing, 0, 'Все локальные медиа должны попасть в экспорт.');
      assertEqual(io.validateImport(exported.data).ok, true, 'Экспортированный объект должен проходить валидацию.');
      const exportedCard = exported.data.cards.find(function (c) { return c.id === testCardId; });
      assert(exportedCard, 'Карточка с медиа должна быть в экспорте.');
      assert(exportedCard.media[0] && typeof exportedCard.media[0].data === 'string' && exportedCard.media[0].data.length > 0, 'Локальное медиа должно быть в base64.');
      assert(exportedCard.media[0].uri.indexOf('media/') === 0, 'URI локального медиа в экспорте должен быть относительным.');

      // Объединение: карточка добавляется в исходное состояние.
      store.setState(original);
      const mergeCounts = await io.importData(exported.data, 'merge');
      assert(mergeCounts.cards >= 1, 'При объединении должна добавиться карточка.');
      let imported = store.getState().cards.find(function (c) { return c.id === testCardId; });
      assert(imported, 'Импортированная карточка не найдена.');
      assertEqual(imported.media.length, 1, 'Медиа должно импортироваться.');
      assertEqual(imported.media[0].source, 'local', 'Импортированное медиа должно быть локальным.');
      const importedKey = imported.media[0].uri.slice(6);
      importedKeys.push(importedKey);
      const importedBlob = await store.idbGetMedia(importedKey);
      assert(importedBlob, 'Импортированный Blob не найден в IndexedDB.');
      assertEqual(await readBlobText(importedBlob), 'hello мир', 'Содержимое импортированного Blob.');

      // Замена: тот же id перезаписывается, новые данные сохраняются.
      const replaceData = {
        schema_version: 1,
        settings: exported.data.settings,
        categories: [{ id: 'stock-cat-party', name: 'Вечеринка', is_stock: true }],
        cards: [Object.assign({}, exportedCard, { text: 'Заменённый текст' })],
        companies: []
      };
      const replaceCounts = await io.importData(replaceData, 'replace');
      assert(replaceCounts.cards >= 1, 'При замене карточка должна обновиться.');
      imported = store.getState().cards.find(function (c) { return c.id === testCardId; });
      assert(imported, 'Карточка после замены не найдена.');
      assertEqual(imported.text, 'Заменённый текст', 'Текст карточки должен замениться.');
      assert(imported.media.length === 1, 'Медиа должно остаться после замены.');
      importedKeys.push(imported.media[0].uri.slice(6));
    } finally {
      for (const key of importedKeys.concat([sourceKey])) {
        try { await store.idbDeleteMedia(key); } catch (e) { /* ignore */ }
      }
      store.setState(original);
      if (rawBefore === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, rawBefore);
    }
  });

  // ---------- 12. Экранирование и безопасные ссылки ----------
  test('Экранирование пользовательских строк и безопасные ссылки', function () {
    assertEqual(utils.esc('<b>&"\'</b>'), '&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;', 'HTML-спецсимволы должны экранироваться.');
    assertEqual(utils.esc(null), '', 'null должен превращаться в пустую строку.');
    assertEqual(utils.safeHttpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1', 'HTTPS-ссылка должна приниматься.');
    assertEqual(utils.safeHttpUrl('http://example.com/'), 'http://example.com/', 'HTTP-ссылка должна приниматься.');
    assertEqual(utils.safeHttpUrl('javascript:alert(1)'), '', 'javascript: должен отклоняться.');
    assertEqual(utils.safeHttpUrl('data:text/html,<script>'), '', 'data: должен отклоняться.');
    assertEqual(utils.guessKindFromUrl('https://example.com/video.mp4?x=1'), 'video', 'Видео определяется по расширению.');
    assertEqual(utils.guessKindFromUrl('https://example.com/photo.png'), 'image', 'Изображение определяется по расширению.');
    assertEqual(utils.exportFilename(new Date(2026, 0, 2, 3, 4)), 'my-truth-or-dare-20260102-0304.json', 'Имя файла экспорта.');
  });

  // ---------- 13. Модальные окна, тосты и просмотрщик ----------
  test('Кастомные модальные окна, тосты и просмотрщик медиа', async function () {
    // Обычная модалка: кнопка действия закрывает и возвращает значение.
    const modalPromise = ui.showModal({
      title: 'Тестовое окно',
      body: '<p>Проверка</p>',
      actions: [{ label: 'OK', value: 'ok', className: 'btn--primary' }]
    });
    await delay(20);
    const modal = document.querySelector('.modal-backdrop .modal');
    assert(modal, 'Модальное окно не создано.');
    assert(document.body.classList.contains('scroll-lock'), 'Фон должен блокироваться на время модального окна.');
    modal.querySelector('[data-modal-action="0"]').click();
    assertEqual(await modalPromise, 'ok', 'Модальное окно должно вернуть значение действия.');
    assertEqual(document.querySelectorAll('.modal-backdrop').length, 0, 'Модальное окно должно закрыться.');
    assertEqual(document.body.classList.contains('scroll-lock'), false, 'Блокировка прокрутки должна сниматься после закрытия.');

    // Неотменяемая модалка: нет крестика, Escape не закрывает.
    const strictPromise = ui.showModal({
      title: 'Строгое окно',
      dismissible: false,
      body: '<p>Закрыть можно только кнопкой</p>',
      actions: [{ label: 'Закрыть', value: 'done', className: 'btn--primary' }]
    });
    await delay(20);
    const strict = document.querySelector('.modal-backdrop .modal');
    assert(strict, 'Строгое модальное окно не создано.');
    assertEqual(strict.querySelector('[data-modal-close]'), null, 'У неотменяемого окна не должно быть крестика.');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await delay(20);
    assert(document.querySelector('.modal-backdrop'), 'Escape не должен закрывать неотменяемое окно.');
    document.querySelector('.modal-backdrop [data-modal-action="0"]').click();
    assertEqual(await strictPromise, 'done', 'Кнопка должна закрыть строгое окно.');

    // Тост.
    ui.toast('Тестовый тост', 'success');
    const toast = document.querySelector('#toast-root .toast');
    assert(toast && toast.textContent.indexOf('Тестовый тост') !== -1, 'Тост не создан.');
    toast.remove();

    // Просмотрщик поверх модалки: Escape закрывает только просмотрщик.
    const underPromise = ui.showModal({
      title: 'Окно под просмотрщиком',
      body: '<p>Остаётся открытым</p>',
      actions: [{ label: 'OK', value: 'ok', className: 'btn--primary' }]
    });
    await delay(20);
    ui.openMediaViewer([{ kind: 'image', source: 'link', uri: 'https://example.com/test.jpg', name: 'test' }], 0, 'Тест');
    await delay(20);
    const viewer = document.getElementById('media-viewer');
    assert(viewer && !viewer.hidden, 'Просмотрщик не открылся.');
    assert(document.body.classList.contains('viewer-open'), 'Класс viewer-open не установлен.');
    assert(document.body.classList.contains('scroll-lock'), 'Фон должен блокироваться и при открытом просмотрщике.');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await delay(20);
    assertEqual(viewer.hidden, true, 'Escape должен закрыть просмотрщик.');
    assert(document.querySelector('.modal-backdrop'), 'Модалка под просмотрщиком не должна закрыться.');
    assertEqual(document.body.classList.contains('viewer-open'), false, 'Класс viewer-open должен сниматься.');
    assert(document.body.classList.contains('scroll-lock'), 'Блокировка должна остаться, пока открыта модалка под просмотрщиком.');
    document.querySelector('.modal-backdrop [data-modal-action="0"]').click();
    assertEqual(await underPromise, 'ok', 'Модалка под просмотрщиком должна закрываться своей кнопкой.');
    assertEqual(document.body.classList.contains('scroll-lock'), false, 'После закрытия всех окон прокрутка разблокируется.');

    // Регрессия: оверлеи внутри миниатюры списка медиа редактора (.media-row__thumb)
    // должны позиционироваться относительно самой миниатюры, а не всего окна,
    // иначе кнопка предпросмотра перехватывает клики по остальным кнопкам формы.
    const probe = document.createElement('div');
    probe.style.cssText = 'width:48px;height:48px;overflow:hidden;margin-left:-9999px';
    probe.innerHTML = '<div class="media-row"><button type="button" class="media-row__thumb"><span class="media-thumb__loading">…</span><span class="media-thumb__play"></span></button></div>';
    document.body.appendChild(probe);
    try {
      const probeThumb = probe.querySelector('.media-row__thumb');
      const thumbRect = probeThumb.getBoundingClientRect();
      Array.prototype.forEach.call(probe.querySelectorAll('.media-thumb__loading, .media-thumb__play'), function (overlay) {
        const r = overlay.getBoundingClientRect();
        assert(r.width <= thumbRect.width + 1 && r.height <= thumbRect.height + 1, 'Оверлей миниатюры медиа не должен выходить за размер миниатюры.');
      });
    } finally {
      probe.remove();
    }
  });

  // ---------- Запуск и панель ----------
  function renderPanel(results) {
    const panel = document.getElementById('test-panel');
    if (!panel) return;
    panel.hidden = false;
    const passed = results.filter(function (r) { return r.ok; }).length;
    const failed = results.length - passed;
    panel.innerHTML =
      '<button type="button" class="icon-btn test-panel__close" id="test-panel-close" aria-label="Скрыть тесты">✕</button>' +
      '<h2>Приёмочные тесты</h2>' +
      '<div class="test-panel__summary ' + (failed ? 'test-panel__summary--fail' : 'test-panel__summary--ok') + '">' +
        (failed ? '❌' : '✅') + ' ' + passed + ' из ' + results.length + ' пройдено' + (failed ? ' · ошибок: ' + failed : '') +
      '</div>' +
      results.map(function (result, index) {
        return '<div class="test-item ' + (result.ok ? 'test-item--pass' : 'test-item--fail') + '">' +
          (result.ok ? '✅ ' : '❌ ') + (index + 1) + '. ' + utils.esc(result.name) +
          (result.ok ? '' : '<div class="test-item__detail">' + utils.esc(result.error) + '</div>') +
          '</div>';
      }).join('');
    const close = document.getElementById('test-panel-close');
    if (close) close.addEventListener('click', function () { panel.hidden = true; });
  }

  function cleanupUI() {
    try {
      if (ui.resetOverlays) {
        ui.resetOverlays();
        return;
      }
      ui.closeMediaViewer();
    } catch (e) { /* ignore */ }
    Array.prototype.forEach.call(document.querySelectorAll('.modal-backdrop'), function (el) { el.remove(); });
    document.body.classList.remove('modal-open', 'viewer-open', 'scroll-lock');
  }

  async function run() {
    const originalState = utils.clone(store.getState());
    const rawBefore = localStorage.getItem(STORAGE_KEY);
    console.group('%cMy Truth or Dare — приёмочные тесты', 'font-weight:bold');
    for (const item of tests) {
      const started = performance.now();
      try {
        await item.fn();
        const ms = Math.round(performance.now() - started);
        panelResults.push({ name: item.name, ok: true, error: '', ms: ms });
        console.log('%c✅ ' + item.name + ' (' + ms + ' мс)', 'color:#4ade80');
      } catch (error) {
        panelResults.push({ name: item.name, ok: false, error: error && error.message ? error.message : String(error) });
        console.error('❌ ' + item.name, error);
      }
    }
    cleanupUI();
    // Восстанавливаем состояние и localStorage, чтобы тесты не портили данные.
    store.setState(originalState);
    if (rawBefore === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, rawBefore);
    try { ui.go('home'); } catch (e) { /* ignore */ }

    const passed = panelResults.filter(function (r) { return r.ok; }).length;
    const failed = panelResults.length - passed;
    console.log('%cИтог: ' + passed + ' / ' + panelResults.length + (failed ? ' (ошибок: ' + failed + ')' : ''), failed ? 'color:#f87171;font-weight:bold' : 'color:#4ade80;font-weight:bold');
    console.groupEnd();
    renderPanel(panelResults);
    window.MTD.testResults = panelResults.slice();
  }

  window.MTD.tests = { tests: tests, run: run, getResults: function () { return panelResults.slice(); } };
  // Даём приложению завершить первичный рендер, затем запускаем.
  setTimeout(function () {
    run().catch(function (error) {
      console.error('Критическая ошибка тестового раннера:', error);
      const panel = document.getElementById('test-panel');
      if (panel) {
        panel.hidden = false;
        panel.textContent = 'Критическая ошибка тестов: ' + (error && error.message ? error.message : String(error));
      }
    });
  }, 80);
})();
