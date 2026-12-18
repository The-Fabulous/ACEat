'use strict';
window.ACEatMaterials = (() => {
  const fields = 'id,kind,title,subject,pages,chapters,status,created_at,started_at,error';
  const config = window.ACEAT_AUTH;
  const db = () => window.ACEatAccount.materialClient();
  const storage = () => db().storage.from('aceat-materials');
  const get = id => document.getElementById(id);
  const check = ({data, error}) => { if (error) throw error; return data; };
  const entry = row => ({
    id: 'upload-' + row.id, material: row.id, title: row.title, subject: row.subject,
    pages: row.pages, chapter_count: row.chapters, format: row.kind === 'book' ? 'classifi' : 'paper',
    description: row.kind === 'book' ? row.pages + ' стр. в PDF' : '4 модуля · 120 заданий',
    preview: row.status !== 'published'
  });
  async function extend(data) {
    try {
      const response = await fetch(config.url + '/rest/v1/materials?status=eq.published&select=' + fields + '&order=created_at.desc',
        {headers:{apikey:config.publishableKey}, signal:AbortSignal.timeout(5000), cache:'no-store'});
      if (!response.ok) throw Error();
      for (const row of await response.json()) data[row.kind === 'book' ? 'textbooks' : 'pastExams'].push(entry(row));
    } catch { console.warn('Дополнительный каталог ACEat недоступен'); }
  }
  async function preview(id, kind) {
    if (!/^upload-[a-f0-9-]{36}$/.test(id)) return null;
    await window.ACEatAccount.ready;
    const row = check(await db().from('materials').select(fields).eq('id',id.slice(7)).eq('kind',kind).in('status',['ready','published']).maybeSingle());
    return row && entry(row);
  }
  async function load(item) {
    await window.ACEatAccount.ready;
    const row = check(await db().from('materials').select('result,kind').eq('id',item.material).single());
    const signed = async name => check(await storage().createSignedUrl(item.material + '/' + name + '.pdf', 14400)).signedUrl;
    const data = row.result;
    data.preview = item.preview;
    data.material = item.material;
    data.paper_url = await signed('paper');
    if (row.kind === 'exam') data.explanations_url = data.scoring_url = await signed('scoring');
    return data;
  }
  const states = {queued:'В очереди',running:'Обрабатывается',failed:'Ошибка',ready:'Готов к проверке',published:'Опубликован'};
  let owner, timer;
  async function history() {
    const user = owner;
    clearTimeout(timer);
    const rows = check(await db().from('materials').select(fields).order('created_at',{ascending:false}));
    if (!owner || user !== owner) return;
    const list = get('material-history');
    list.replaceChildren();
    if (!rows.length) list.textContent = 'Здесь появятся загруженные материалы.';
    for (const row of rows) {
      const card = document.createElement('article');
      const info = document.createElement('div'); card.append(info);
      addText(info,'strong',row.title);
      addText(info,'p',[row.kind === 'book' ? 'Учебник' : 'Экзамен',new Date(row.created_at).toLocaleString('ru'),states[row.status],row.error].filter(Boolean).join(' · '));
      if (['ready','published'].includes(row.status)) {
        const link = addText(card,'a','Предпросмотр ↗');
        link.href = '#' + row.kind + '/upload-' + row.id;
        link.target = '_blank'; link.rel = 'noopener';
      }
      const next = {ready:'published',published:'ready',failed:'queued'}[row.status] ||
        (row.status === 'running' && Date.now()-Date.parse(row.started_at)>3900000 ? 'queued' : null);
      if (next) {
        const button = addText(card,'button',{published:'Опубликовать',ready:'Снять с публикации',queued:'Повторить'}[next],'button secondary');
        button.onclick = async () => {
          button.disabled = true;
          try {
            if (next === 'published') {
              const item = entry(row);
              const data = await load(item);
              if (row.kind === 'book') validateBook(data,item.id);
              else window.ACEatExamEngine.validate(data,item.id);
              if (!confirm('Материал проверен? Оригинальные PDF и результат обработки станут доступны всем посетителям.')) return;
            }
            check(await db().rpc('material_action',{target:row.id,action:next}));
            if (next === 'queued') await history();
            else location.reload();
          } catch (error) { get('material-status').textContent = 'Не удалось изменить статус. ' + error.message; }
          finally { button.disabled = false; }
        };
      }
      list.append(card);
    }
    if (rows.some(row => ['queued','running'].includes(row.status))) timer = setTimeout(refresh,30000);
  }
  function refresh() { history().catch(() => { get('material-status').textContent = 'Не удалось обновить историю.'; }); }
  async function identify() {
    const user = window.ACEatAccount.identity();
    if (!user || !db()) return;
    const {data} = await db().rpc('can_edit_materials');
    if (data !== true || window.ACEatAccount.identity() !== user) return;
    owner = user; get('material-panel').hidden = false; refresh();
  }
  document.addEventListener('DOMContentLoaded', () => {
    const form = get('material-form'), status = get('material-status'), el = form.elements;
    window.addEventListener('aceat:identity-changing', () => {
      owner = null; clearTimeout(timer); get('material-panel').hidden = true;
      form.reset(); sync(); status.textContent = ''; get('material-history').replaceChildren();
    });
    window.addEventListener('aceat:identity-changed', identify);
    function sync() {
      const book = el.kind.value === 'book';
      get('material-book').hidden = get('material-book').disabled = !book;
      el.scoring.disabled = el.scoring.parentElement.hidden = book;
    }
    el.kind.onchange = sync; sync();
    get('material-refresh').onclick = refresh;
    form.onsubmit = async event => {
      event.preventDefault();
      const user = owner, id = crypto.randomUUID(), paths = [];
      const book = el.kind.value === 'book';
      const row = {id,kind:el.kind.value,title:el.title.value.trim(),subject:book ? el.subject.value : 'mixed',
        first_page:book ? +el.first.value : 1,last_page:book ? +el.last.value : 1};
      const files = (book ? ['paper'] : ['paper','scoring']).map(name=>[name,el[name].files[0]]);
      el.submitJob.disabled = true;
      try {
        if (!row.title || row.last_page < row.first_page || row.last_page-row.first_page >= 500) throw Error('Проверь название и диапазон страниц.');
        for (const [,file] of files) {
          if (!file || file.size > 52428800 || await file.slice(0,5).text() !== '%PDF-') throw Error('Нужен PDF до 50 МБ.');
        }
        for (const [name,file] of files) {
          if (!user || user !== owner) throw Error('Войди снова.');
          status.textContent = 'Загрузка · ' + file.name;
          const path = id + '/' + name + '.pdf';
          check(await storage().upload(path,file,{contentType:'application/pdf',upsert:false}));
          paths.push(path);
        }
        check(await db().from('materials').insert(row));
        form.reset(); sync(); status.textContent = 'В очереди. Можно закрыть вкладку.'; refresh();
      } catch (error) {
        if (paths.length) await storage().remove(paths).catch(()=>{});
        status.textContent = 'Ошибка загрузки. ' + error.message;
      } finally { el.submitJob.disabled = false; }
    };
    window.ACEatAccount.ready.then(identify);
  });
  return {extend,preview,load};
})();
