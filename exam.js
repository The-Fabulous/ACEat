'use strict';

(() => {
  const sourceUrl = value => {
    const base = globalThis.ACEAT_AUTH?.url;
    if (base && typeof value === 'string' && value.startsWith(base + '/storage/v1/object/sign/aceat-materials/')) {
      const path = new URL(value).pathname;
      if (/^\/storage\/v1\/object\/sign\/aceat-materials\/[a-f0-9-]{36}\/(paper|scoring)\.pdf$/.test(path)) return value;
    }
    try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'satsuite.collegeboard.org' && /^\/media\/pdf\/[a-z0-9-]+\.pdf$/.test(url.pathname) ? url.href : null; } catch { return null; }
  };
  function numberValue(value) {
    const text = String(value).trim().replace(/−/g, '-').replace(',', '.');
    if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:\/\d+)?$/.test(text) || text.length > 24) return null;
    const [numerator, denominator = '1'] = text.split('/').map(Number);
    const result = numerator / Number(denominator);
    return Number.isFinite(result) ? result : null;
  }
  function questions(exam) {
    return exam.modules.flatMap((module, moduleIndex) => module.questions.map(question => ({ ...question, id: `${module.id}:${question.number}`, moduleIndex, section: module.section })));
  }
  function validAnswer(question, value) {
    return question.type === 'choice' ? /^[ABCD]$/.test(value || '') : numberValue(value || '') !== null;
  }
  function isCorrect(question, value) {
    if (!validAnswer(question, value)) return false;
    if (question.type === 'choice') return question.answers.includes(value);
    const actual = numberValue(value);
    return question.answers.some(expected => Math.abs(actual - numberValue(expected)) <= 1e-10 * Math.max(1, Math.abs(numberValue(expected))));
  }
  function validate(exam, id) {
    if (!exam || exam.format !== 'aceat.paper-exam.v1' || exam.id !== id || !Number.isInteger(exam.revision) || !sourceUrl(exam.paper_url) || !sourceUrl(exam.scoring_url) || !sourceUrl(exam.explanations_url) || typeof exam.title !== 'string' || !Number.isInteger(exam.page_count) || !Array.isArray(exam.modules) || exam.modules.length !== 4) throw new Error('Некорректные данные варианта.');
    const ids = new Set();
    for (const module of exam.modules) {
      if (!module || !/^[a-z0-9-]+$/.test(module.id) || ids.has(module.id) || !['reading', 'math'].includes(module.section) || typeof module.title !== 'string' || !Array.isArray(module.questions) || !module.questions.length || module.questions.length > 100) throw new Error('Повреждены данные модуля.');
      ids.add(module.id);
      module.questions.forEach((q, index) => {
        const validBox = box => Array.isArray(box) && box.length === 5 && box.every(Number.isInteger) && box[0] >= 1 && box[0] <= exam.page_count && box[1] >= 0 && box[2] >= 0 && box[1] < box[3] && box[2] < box[4] && box[3] <= 612 && box[4] <= 792;
        if (!Array.isArray(q?.regions?.prompt) || !q.regions.prompt.length || !Array.isArray(q.regions.choices) || q.regions.choices.length !== (q.type === 'choice' ? 4 : 0) || ![...q.regions.prompt, ...q.regions.choices].every(validBox)) throw new Error('Повреждена разметка вопроса.');
        if (!q || q.number !== index + 1 || !Number.isInteger(q.page) || q.page < 1 || q.page > exam.page_count || !['choice', 'number'].includes(q.type) || !Array.isArray(q.answers) || !q.answers.length || q.answers.length > 8 || q.answers.some(answer => typeof answer !== 'string' || !validAnswer(q, answer)) || (q.type === 'choice' && q.answers.length !== 1)) throw new Error('Повреждены данные вопроса.');
      });
    }
    for (const section of ['reading', 'math']) {
      const total = questions(exam).filter(q => q.section === section).length;
      const table = exam.scoring?.[section];
      if (!total || !Array.isArray(table) || table.length !== total + 1 || table.some((row, index) => !Array.isArray(row) || row.length !== 2 || row.some(n => !Number.isInteger(n) || n < 200 || n > 800) || row[0] > row[1] || (index && (row[0] < table[index - 1][0] || row[1] < table[index - 1][1])))) throw new Error('Повреждена таблица баллов.');
    }
    return exam;
  }
  function restore(exam, saved) {
    const list = questions(exam);
    const state = { answers: {}, flags: [], index: 0, submitted: false };
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return state;
    for (const q of list) {
      const value = saved.answers?.[q.id];
      if (typeof value === 'string' && value.length <= 24) state.answers[q.id] = value;
      if (Array.isArray(saved.flags) && saved.flags.includes(q.id)) state.flags.push(q.id);
    }
    if (Number.isInteger(saved.index) && saved.index >= 0 && saved.index < list.length) state.index = saved.index;
    state.submitted = saved.submitted === true;
    state.attemptId = /^[0-9a-f-]{36}$/i.test(saved.attemptId || '') ? saved.attemptId : null;
    state.submittedAt = Number.isFinite(Date.parse(saved.submittedAt)) ? saved.submittedAt : null;
    state.updatedAt = Number.isFinite(Date.parse(saved.updatedAt)) ? saved.updatedAt : null;
    return state;
  }
  function grade(exam, answers) {
    const rows = questions(exam).map(q => ({ ...q, value: answers[q.id] || '', answered: validAnswer(q, answers[q.id]), correct: isCorrect(q, answers[q.id]) }));
    const result = { total: rows.length, correct: rows.filter(q => q.correct).length, unanswered: rows.filter(q => !q.answered).length, questions: rows, sections: {} };
    for (const section of ['reading', 'math']) {
      const group = rows.filter(q => q.section === section);
      const correct = group.filter(q => q.correct).length;
      result.sections[section] = { total: group.length, correct, range: exam.scoring[section][correct] };
    }
    result.range = [0, 1].map(index => result.sections.reading.range[index] + result.sections.math.range[index]);
    return result;
  }
  globalThis.ACEatExamEngine = { sourceUrl, numberValue, questions, validAnswer, isCorrect, validate, restore, grade };
  if (typeof document === 'undefined') return;

  const get = id => document.getElementById(id);
  const manifests = new Map();
  let exam, state, list, generation = 0, confirmation, storageOwner, attemptStorageKey;
  let pdfLibrary, pdfTask, renderTask, renderGeneration = 0, cachedPage;
  const PDF_JS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/';
  function releasePaper() {
    renderGeneration += 1;
    renderTask?.cancel(); renderTask = null;
    if (pdfTask) pdfTask.destroy().catch(() => {});
    pdfTask = null;
    cachedPage = null; get('exam-paper-view').replaceChildren();
  }
  async function renderPage(question) {
    const token = ++renderGeneration;
    renderTask?.cancel(); renderTask = null;
    const view = get('exam-paper-view');
    view.replaceChildren();
    get('exam-paper-status').textContent = '';
    const pending = setTimeout(() => {
      if (token === renderGeneration) get('exam-paper-status').textContent = 'Загружаем задание…';
    }, 250);
    get('exam-page-number').textContent = 'Задание ' + (state.index + 1) + ' из ' + list.length;
    const labels = [...get('exam-choices').querySelectorAll('label')];
    try {
      if (!pdfLibrary) pdfLibrary = import(`${PDF_JS}build/pdf.min.mjs`).then(library => {
        library.GlobalWorkerOptions.workerSrc = `${PDF_JS}build/pdf.worker.min.mjs`;
        return library;
      }).catch(error => { pdfLibrary = null; throw error; });
      const library = await pdfLibrary;
      if (token !== renderGeneration || !exam) return;
      if (!pdfTask) {
        const base = new URL(window.ACEAT_CHAT_API || './', document.baseURI);
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
        if (base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) throw new Error('Unsupported source address');
        const url = exam.material ? new URL(exam.paper_url) : new URL(`${base.pathname.replace(/\/$/, '')}/api/papers/${exam.id}`, base);
        pdfTask = library.getDocument({ url: url.href, disableRange: true, disableStream: true, isEvalSupported: false, useWasm: false, standardFontDataUrl: `${PDF_JS}standard_fonts/` });
      }
      const documentPdf = await pdfTask.promise;
      const { prompt, choices } = question.regions;
      const scale = 3;
      for (const number of new Set([...prompt, ...choices].map(box => box[0]))) {
        if (token !== renderGeneration) return;
        if (cachedPage?.number !== number) {
          const sheet = await documentPdf.getPage(number);
          if (token !== renderGeneration) return;
          const viewport = sheet.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
          renderTask = sheet.render({ canvas, canvasContext: canvas.getContext('2d'), viewport });
          await renderTask.promise;
          if (token !== renderGeneration) return;
          cachedPage = { number, canvas };
        }
        function crop([, left, top, right, bottom], description) {
          const part = document.createElement('canvas');
          part.width = (right - left) * scale; part.height = (bottom - top) * scale;
          part.getContext('2d').drawImage(cachedPage.canvas, left * scale, top * scale, part.width, part.height, 0, 0, part.width, part.height);
          part.setAttribute('role', 'img'); part.setAttribute('aria-label', description);
          return part;
        }
        for (const box of prompt) if (box[0] === number) view.append(crop(box, 'Условие задания ' + question.number));
        choices.forEach((box, i) => {
          if (box[0] !== number) return;
          const label = labels[i];
          label.replaceChildren(label.querySelector('input'), crop(box, 'Вариант ' + 'ABCD'[i]));
        });
      }
      get('exam-paper-status').textContent = '';
    } catch (error) {
      if (token === renderGeneration && error.name !== 'RenderingCancelledException') {
        console.warn('SAT page viewer:', error.message);
        get('exam-paper-status').textContent = 'Не удалось загрузить страницу заданий. Проверь соединение и доступность сервера или открой оригинал по ссылке выше.';
        if (pdfTask) pdfTask.destroy().catch(() => {});
        pdfTask = null;
      }
    } finally {
      clearTimeout(pending);
    }
  }
  function storageKey() { return attemptStorageKey; }
  function save() {
    if (exam?.preview) { get('exam-save-status').textContent = 'Предпросмотр · ответы не сохраняются'; return; }
    if (!exam || storageOwner !== (window.ACEatAccount?.identity() || null)) return;
    const previousUpdated = state.updatedAt;
    state.updatedAt = new Date().toISOString();
    if (!state.attemptId) state.attemptId = state.submitted && window.ACEatResultsModel ? window.ACEatResultsModel.legacyId(exam, state) : crypto.randomUUID();
    if (state.submitted && !state.submittedAt) state.submittedAt = previousUpdated || state.updatedAt;
    try { localStorage.setItem(storageKey(), JSON.stringify(state)); get('exam-save-status').textContent = 'Прогресс сохранён в этом браузере'; }
    catch { get('exam-save-status').textContent = 'Браузер блокирует сохранение. Прогресс доступен до закрытия страницы.'; }
    window.ACEatAccount?.saveExam(exam, state);
    if (state.submitted) window.ACEatResults?.capture(exam, state, storageOwner);
  }
  function renderNavigation() {
    const question = list[state.index];
    const module = exam.modules[question.moduleIndex];
    Array.from(get('exam-module').children).forEach((button, index) => {
      button.setAttribute('aria-pressed', String(index === question.moduleIndex));
    });
    get('exam-position').textContent = `${question.number} / ${module.questions.length}`;
    const nav = get('exam-question-grid'); nav.replaceChildren();
    module.questions.forEach(q => {
      const index = list.findIndex(item => item.id === `${module.id}:${q.number}`);
      const row = list[index];
      const answered = validAnswer(row, state.answers[row.id]);
      const flag = state.flags.includes(row.id);
      const button = addText(nav, 'button', String(q.number), 'exam-number'); button.type = 'button';
      button.dataset.state = state.submitted ? (isCorrect(row, state.answers[row.id]) ? 'correct' : answered ? 'wrong' : 'blank') : answered ? 'answered' : 'blank';
      button.dataset.flagged = String(flag);
      button.setAttribute('aria-label', `Вопрос ${q.number}${answered ? ', ответ записан' : ', без ответа'}${flag ? ', отмечен' : ''}`);
      if (index === state.index) button.setAttribute('aria-current', 'step');
      button.addEventListener('click', () => selectQuestion(index));
    });
    const count = list.filter(q => validAnswer(q, state.answers[q.id])).length;
    get('exam-progress').textContent = `Ответов: ${count} / ${list.length}`;
    get('exam-progress-bar').value = count; get('exam-progress-bar').max = list.length;
  }
  function renderQuestion() {
    const question = list[state.index];
    const value = state.answers[question.id] || '';
    get('exam-question-title').textContent = `Вопрос ${question.number} из ${exam.modules[question.moduleIndex].questions.length}`;
    get('exam-module-title').textContent = exam.modules[question.moduleIndex].title;
    const choices = get('exam-choices'); choices.replaceChildren(); choices.hidden = question.type !== 'choice';
    addText(choices, 'legend', 'Выбери ответ');
    for (const letter of ['A', 'B', 'C', 'D']) {
      const label = document.createElement('label'); label.className = 'exam-option';
      const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'exam-answer'; radio.value = letter; radio.checked = value === letter; radio.disabled = state.submitted;
      radio.addEventListener('change', () => recordAnswer(letter));
      label.append(radio, document.createTextNode(letter)); choices.append(label);
    }
    get('exam-numeric-wrap').hidden = question.type !== 'number';
    get('exam-numeric').value = value; get('exam-numeric').disabled = state.submitted;
    get('exam-input-help').textContent = 'Можно вводить целое число, десятичную дробь или обычную дробь: −12, 0.25, 1/4.';
    get('exam-numeric').removeAttribute('aria-invalid');
    get('exam-flag').checked = state.flags.includes(question.id);
    get('exam-clear-answer').disabled = state.submitted || !value;
    get('exam-prev').disabled = state.index === 0;
    get('exam-next').disabled = state.index === list.length - 1;
    get('exam-finish').hidden = state.submitted;
    const feedback = get('exam-feedback'); feedback.hidden = !state.submitted;
    if (state.submitted) {
      const correct = isCorrect(question, value);
      feedback.dataset.correct = String(correct);
      feedback.textContent = `${correct ? 'Верно' : validAnswer(question, value) ? 'Неверно' : 'Без ответа'}. Твой ответ: ${value || '—'}. Правильный ответ: ${question.answers.join(' или ')}.`;
    }
    renderPage(question);
    renderNavigation();
  }
  function recordAnswer(value) {
    if (!exam || state.submitted) return;
    const question = list[state.index];
    state.answers[question.id] = value;
    get('exam-clear-answer').disabled = !value;
    if (question.type === 'number') {
      const invalid = Boolean(value) && !validAnswer(question, value);
      get('exam-numeric').setAttribute('aria-invalid', String(invalid));
      get('exam-input-help').textContent = invalid ? 'Введи число или дробь. Например: −12, 0.25, 1/4. Знаменатель должен отличаться от нуля.' : 'Можно вводить целое число, десятичную дробь или обычную дробь: −12, 0.25, 1/4.';
    }
    save(); renderNavigation();
  }
  function selectQuestion(index) {
    if (!exam || index < 0 || index >= list.length) return;
    state.index = index; save(); renderQuestion();
    get('exam-paper-view').scrollTop = 0;
    document.querySelector('.exam-response').scrollTop = 0;
    const layout = document.querySelector('.exam-layout');
    if (layout.getBoundingClientRect().top < -60) layout.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  const rangeText = range => range[0] === range[1] ? String(range[0]) : `${range[0]}–${range[1]}`;
  function renderResult() {
    const root = get('exam-result'); root.hidden = !state.submitted; root.replaceChildren();
    if (!state.submitted) return;
    const result = grade(exam, state.answers);
    addText(root, 'p', 'ПОПЫТКА ЗАВЕРШЕНА', 'tiny-label');
    addText(root, 'h2', `${result.correct} из ${result.total} верно`);
    addText(root, 'p', `Без ответа: ${result.unanswered}. Ориентировочный диапазон SAT: ${rangeText(result.range)}.`);
    const scores = document.createElement('div'); scores.className = 'exam-scores';
    for (const [key, title] of [['reading', 'Reading & Writing'], ['math', 'Math']]) {
      const section = result.sections[key]; const block = document.createElement('div');
      addText(block, 'strong', title); addText(block, 'span', `${section.correct} / ${section.total} · ${rangeText(section.range)} баллов`); scores.append(block);
    }
    root.append(scores);
    addText(root, 'p', 'Диапазон рассчитан по официальной таблице для этого неадаптивного бумажного варианта.', 'editor-help');
    const review = addText(root, 'button', 'Разобрать ошибки', 'button secondary'); review.type = 'button';
    const firstWrong = result.questions.findIndex(q => !q.correct); review.disabled = firstWrong < 0;
    review.addEventListener('click', () => { selectQuestion(firstWrong); get('exam-question-title').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    const link = addText(root, 'a', exam.material ? 'Ключи и шкала ↗' : 'Официальные объяснения ответов ↗', 'exam-source'); link.href = sourceUrl(exam.explanations_url); link.target = '_blank'; link.rel = 'noopener noreferrer';
  }
  function confirmAction(title, text, label, action) {
    get('exam-confirm-title').textContent = title; get('exam-confirm-text').textContent = text;
    get('exam-confirm-ok').textContent = label; confirmation = action; get('exam-confirm').showModal();
  }
  get('exam-confirm-cancel').addEventListener('click', () => { confirmation = null; get('exam-confirm').close(); });
  get('exam-confirm-ok').addEventListener('click', () => { const action = confirmation; confirmation = null; get('exam-confirm').close(); action?.(); });

  get('exam-numeric').addEventListener('input', event => recordAnswer(event.target.value));
  get('exam-flag').addEventListener('change', event => {
    const id = list[state.index].id; state.flags = state.flags.filter(item => item !== id);
    if (event.target.checked) state.flags.push(id); save(); renderNavigation();
  });
  get('exam-clear-answer').addEventListener('click', () => { recordAnswer(''); renderQuestion(); });
  get('exam-prev').addEventListener('click', () => selectQuestion(state.index - 1));
  get('exam-next').addEventListener('click', () => selectQuestion(state.index + 1));
  get('exam-finish').addEventListener('click', () => {
    const unanswered = grade(exam, state.answers).unanswered;
    confirmAction('Завершить попытку?', unanswered ? `Без ответа осталось ${unanswered} вопросов. Можно вернуться к ним или проверить текущие ответы.` : 'Все ответы записаны. Проверить результат?', 'Проверить ответы', () => { state.submitted = true; state.submittedAt = new Date().toISOString(); save(); renderQuestion(); renderResult(); get('exam-result').scrollIntoView({ behavior: 'smooth' }); });
  });
  get('exam-restart').addEventListener('click', () => confirmAction('Начать заново?', 'Начнётся новая попытка. Завершённый результат останется в истории кабинета.', 'Начать заново', () => { if (state.submitted) window.ACEatResults?.capture(exam, state, storageOwner); state = restore(exam, null); save(); renderResult(); renderQuestion(); }));
  function leave() {
    generation += 1; exam = null; confirmation = null;
    releasePaper(); get('exam-confirm').close();
  }
  async function open(id) {
    const token = ++generation;
    exam = null; releasePaper();
    get('exam-title').textContent = 'Открываем вариант…'; get('exam-state').hidden = false; get('exam-state').textContent = 'Загружаем задания и ключи…'; get('exam-body').hidden = true;
    await catalogReady;
    try {
      const entry = catalog.pastExams.find(item => item.id === id) || await window.ACEatMaterials?.preview(id, 'exam');
      if (catalogFailed || !entry || !entry.material && !/^\.\/data\/exams\/[a-z0-9-]+\.json$/.test(entry.exam_path || '')) throw new Error('Вариант недоступен. Вернись к списку экзаменов и попробуй ещё раз.');
      let data = entry.material ? validate(await window.ACEatMaterials.load(entry), id) : manifests.get(id);
      if (!data) {
        const response = await fetch(entry.exam_path, { cache: 'no-cache' });
        if (!response.ok) throw new Error('Не удалось загрузить вариант. Проверь соединение и обнови страницу.');
        data = validate(await response.json(), id); manifests.set(id, data);
      }
      await window.ACEatAccount?.ready;
      if (token !== generation || location.hash !== `#exam/${id}`) return;
      exam = data; list = questions(exam);
      storageOwner = window.ACEatAccount?.identity() || null;
      attemptStorageKey = window.ACEatAccount?.examStorageKey(exam) || `aceat:exam:${exam.id}:v${exam.revision}`;
      let saved; try { saved = JSON.parse(localStorage.getItem(storageKey())); } catch { saved = null; }
      state = restore(exam, saved);
      get('exam-title').textContent = exam.title; document.title = `ACEat — ${exam.title}`;
      get('exam-module').replaceChildren();
      exam.modules.forEach((module, index) => {
        const button = addText(get('exam-module'), 'button', module.title.replace('Reading & Writing', 'R&W').replace(' · Модуль', ''));
        button.type = 'button';
        button.title = module.title;
        button.setAttribute('aria-label', module.title);
        button.addEventListener('click', () => {
          if (list[state.index].moduleIndex !== index) selectQuestion(list.findIndex(q => q.moduleIndex === index));
        });
      });
      get('exam-original').href = sourceUrl(exam.paper_url);
      get('exam-state').hidden = true; get('exam-body').hidden = false;
      save(); renderResult(); renderQuestion();
    } catch (error) {
      if (token !== generation) return;
      get('exam-title').textContent = 'Вариант недоступен'; get('exam-state').textContent = error.message || 'Не удалось открыть вариант.';
    }
  }
  window.ACEatExams = { open, leave };
  for (const event of ['aceat:identity-changed', 'aceat:cloud-refreshed']) window.addEventListener(event, () => {
    const active = /^#exam\/([a-z][a-z0-9-]{0,63})$/.exec(location.hash);
    if (active) open(active[1]);
  });
  const route = /^#exam\/([a-z][a-z0-9-]{0,63})$/.exec(location.hash);
  if (route) open(route[1]);
})();
