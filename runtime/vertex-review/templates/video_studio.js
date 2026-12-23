// A clip-local drawing surface. All coordinates are normalized to the video,
// never the letterbox. The source clips and their audited annotations stay immutable.
function createVideoStudio(clips, initialId, pausePair) {
  const root = document.getElementById('studio');
  if (!root || !clips.length) return null;
  const el = name => document.getElementById('studio-' + name);
  const heading = root.parentElement.querySelector('.section-head');
  if (heading) heading.insertBefore(el('tools'),heading.querySelector('#compare-switch'));
  const player = el('video'), canvas = el('canvas'), ctx = canvas.getContext('2d');
  const input = el('note'), scrub = el('scrub');
  const records = new Map();
  const colors = Array.from(root.querySelectorAll('[data-color]'), b => b.dataset.color);
  const tools = Array.from(root.querySelectorAll('[data-tool]'), b => b.dataset.tool);
  const clipIndex = id => clips.findIndex(c => c.id === id);
  const schema = 'vertex-clip-drawings/v1';
  const maxBytes = 4 * 1024 * 1024, maxRecords = 1024;
  const encode = list => new Blob([JSON.stringify({schema,source:root.dataset.source,records:list})],
    {type:'application/json'});
  let clip = clips.find(c => c.id === initialId) || clips[0];
  let tool = 'watch', color = root.querySelector('[data-color][aria-pressed=true]').dataset.color;
  let drawing, pointer, moving = -1, dragStart, dirty = false, undo = [], marks = [];
  let active = false, stopAtMarks = true, previous = 0, target = null, at = 0;
  const clock = t => Number(t).toFixed(2) + '秒';
  const notify = text => { el('message').textContent = text; };
  const key = (index, time) => index + '/' + time;
  const entries = () => [...records.values()].sort((a,b) => a.clip - b.clip || a.ms - b.ms);
  const current = () => entries().filter(r => r.clip === clipIndex(clip.id));
  const recordAt = time => current().find(r => Math.abs(r.ms - time) < 50);
  const seeded = () => clip.annotation;
  const sameMoment = () => seeded() && Math.abs(player.currentTime - seeded().timeSec) < .08;
  const button = (label, action, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.className = cls;
    b.onclick = action;
    return b;
  };
  function pressChoice(group, value) {
    for (const b of root.querySelectorAll('[data-' + group + ']')) {
      b.setAttribute('aria-pressed', String(b.dataset[group] === value));
    }
  }
  function show(section) {
    pressChoice('side', section);
    for (const name of ['guide','queue','saved']) el(name).hidden = name !== section;
    if (section === 'queue') {
      const row = el('queue').querySelector('[aria-pressed=true]');
      if (row) el('queue').scrollTop += row.getBoundingClientRect().top - el('queue').getBoundingClientRect().top - 14;
    }
  }
  for (const b of root.querySelectorAll('[data-side]')) b.onclick = () => show(b.dataset.side);
  function paint(shape) {
    const {width:w, height:h} = canvas;
    const points = shape.points.map(([x,y]) => [x*w,y*h]);
    const [x,y] = points[0], [u,v] = points.at(-1);
    const size = Math.max(2, w/320);
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = shape.color;
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.lineWidth = size;
    ctx.shadowColor = '#071a2199'; ctx.shadowBlur = size;
    ctx.beginPath();
    if (shape.kind === 'text') {
      ctx.font = '600 ' + Math.max(16,w/36) + 'px system-ui,sans-serif';
      ctx.textBaseline = 'middle';
      const y0 = Math.min(h-size*5, Math.max(size*5, y));
      const x0 = Math.min(x, Math.max(size, w-ctx.measureText(shape.text).width-size));
      ctx.strokeStyle = '#0b191de6';
      ctx.strokeText(shape.text,x0,y0,w-size*2);
      ctx.fillText(shape.text,x0,y0,w-size*2);
    } else if (shape.kind === 'space' || shape.kind === 'circle') {
      const r = Math.hypot(u-x,v-y);
      ctx.ellipse(x,y,shape.kind === 'space' ? Math.abs(u-x) : r,shape.kind === 'space' ? Math.abs(v-y) : r,0,0,Math.PI*2);
      ctx.stroke();
      ctx.globalAlpha = .24; ctx.fill();
    } else {
      ctx.moveTo(x,y);
      for (const p of points.slice(1)) ctx.lineTo(...p);
      if (shape.kind === 'arrow') {
        const angle = Math.atan2(v-y,u-x), tip = Math.min(size*5, Math.hypot(u-x,v-y)*.5);
        for (const theta of [angle-.5,angle+.5]) {
          ctx.moveTo(u,v);
          ctx.lineTo(u-tip*Math.cos(theta),v-tip*Math.sin(theta));
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  function draw() {
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if (!player.paused || player.seeking || player.readyState < 2) return;
    if (sameMoment()) for (const s of seeded().shapes) {
      const tint = /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#cb9eff';
      const points = s.type === 'space' ? [[s.cx,s.cy],[s.cx+s.rx,s.cy+s.ry]] : [[s.x1,s.y1],[s.x2,s.y2]];
      if (['space','arrow'].includes(s.type) && points.flat().every(Number.isFinite)) paint({kind:s.type,points,color:tint});
    }
    marks.forEach((mark,i) => { if (!drawing || i !== moving) paint(mark); });
    if (drawing) paint(drawing);
  }
  function sizeCanvas() {
    const w = player.videoWidth, h = player.videoHeight;
    if (!w || !h) return;
    const scale = Math.min(1,1920/w,1920/h);
    canvas.width = Math.round(w*scale); canvas.height = Math.round(h*scale);
    const fit = Math.min(player.clientWidth/w, player.clientHeight/h);
    canvas.style.width = w*fit + 'px'; canvas.style.height = h*fit + 'px';
    draw();
  }
  new ResizeObserver(sizeCanvas).observe(player);
  function chooseTool(name) {
    tool = name; drawing = null; moving = -1; el('cue').hidden = true;
    pressChoice('tool', tool); canvas.classList.toggle('watch',tool === 'watch');
    if (tool !== 'watch') player.pause();
    draw();
    if (tool === 'text' && !input.value.trim()) {
      notify('下のコメント欄に文字を入力して映像をクリックしてください。');
      input.focus();
    }
  }
  for (const b of root.querySelectorAll('[data-tool]')) b.onclick = () => chooseTool(b.dataset.tool);
  el('size').onchange = () => chooseTool('space');
  for (const b of root.querySelectorAll('[data-color]')) {
    b.style.setProperty('--color', b.dataset.color);
    b.onclick = () => { color = b.dataset.color; pressChoice('color', color); };
  }
  // Keep the editor's output within the same limits as import, even after a merge.
  function fits(next, note) {
    if (!next.length && !note.trim()) return true;
    const id = clipIndex(clip.id), old = recordAt(at);
    const list = entries().filter(r => r !== old);
    list.push({clip:id,ms:old?.ms ?? at,note,shapes:next});
    if (list.length <= maxRecords && encode(list).size <= maxBytes) return true;
    notify('指示の保存上限です。ファイルへ保存し、不要な記録を削除してください。');
    return false;
  }
  function pauseForEdit() {
    if (!player.paused) player.pause();
    if (!dirty && !player.seeking && Math.round(player.currentTime*1000) !== at) restore();
  }
  function edit(next) {
    if (!fits(next,input.value)) return draw();
    undo.push(marks);
    if (undo.length > 64) undo.shift();
    marks = next;
    dirty = true;
    updateControls(); draw();
  }
  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return [[event.clientX-rect.left,rect.width],[event.clientY-rect.top,rect.height]]
      .map(([a,b]) => Math.max(0,Math.min(1,Math.round(10000*a/b)/10000)));
  }
  canvas.onpointerdown = e => {
    if (drawing || !e.isPrimary || e.button !== 0 || tool === 'watch' || player.readyState < 2 || player.seeking) return;
    if (tool === 'text' && !input.value.trim()) return input.focus();
    pauseForEdit();
    const p = point(e);
    // The original observation is read-only. Only user-created spaces can move.
    moving = tool === 'space' ? marks.findLastIndex(s => s.kind === 'space'
      && Math.hypot(p[0]-s.points[0][0],p[1]-s.points[0][1]) < .036) : -1;
    if (moving < 0 && marks.length >= 64) return notify('1つの時刻に描ける図形は64個までです。');
    canvas.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    dragStart = p;
    drawing = moving >= 0 ? { ...marks[moving] } : {kind:tool,color,points:[p,p]};
    if (tool === 'text') drawing.text = input.value.trim().slice(0,80);
    draw();
  };
  function moveSpace(e) {
    const pointer = point(e);
    const points = marks[moving].points;
    const delta = pointer.map((value,i) => Math.min(1-Math.max(points[0][i],points[1][i]),
      Math.max(-Math.min(points[0][i],points[1][i]),value-dragStart[i])));
    drawing.points = points.map(p => p.map((v,i) => Math.round((v+delta[i])*10000)/10000));
  }
  canvas.onpointermove = e => {
    if (!drawing || e.pointerId!==pointer) return;
    if (moving >= 0) moveSpace(e);
    else if (tool === 'pen' && drawing.points.length < 512) drawing.points.push(point(e));
    else drawing.points[drawing.points.length-1] = point(e);
    draw();
  };
  canvas.onpointerup = e => {
    if (!drawing || e.pointerId!==pointer) return;
    const shape = drawing;
    if (moving >= 0) {
      moveSpace(e);
      const next = marks.map((m,i) => i===moving ? drawing : m);
      drawing = null; moving = -1;
      return edit(next);
    }
    drawing = null;
    const [x,y] = shape.points[0], [u,v] = point(e);
    shape.points[shape.points.length-1] = [u,v];
    if (tool === 'space' && (Math.abs(u-x)<.008 || Math.abs(v-y)<.008)) {
      const radius = { small:.055, medium:.09, large:.14 }[el('size').value] ?? .045+.09*y;
      const ry = radius*(.25+.38*y);
      shape.points[1] = [x+(x>.85?-radius:radius),y+(y>.9?-ry:ry)];
    }
    if (tool !== 'text' && tool !== 'space' && shape.points.length === 2 && u===x && v===y) return draw();
    edit([...marks,shape]);
  };
  canvas.onpointercancel = canvas.onlostpointercapture = e => {
    if (e.pointerId===pointer) { drawing = null; moving = -1; draw(); }
  };
  el('undo').onclick = () => {
    if (undo.length && fits(undo.at(-1),input.value)) { marks = undo.pop(); dirty = true; draw(); updateControls(); }
  };
  el('clear').onclick = () => edit([]);
  let previousNote = '';
  input.onfocus = input.onbeforeinput = pauseForEdit;
  input.oninput = () => {
    const next = input.value;
    pauseForEdit();
    input.value = next;
    if (!fits(marks,next)) { input.value = previousNote; return; }
    previousNote = next; dirty = true; updateControls();
  };
  function updateControls() {
    const missing = player.readyState < 2 || Boolean(player.error);
    for (const id of ['play','forward','back','scrub','image','save']) el(id).disabled = missing;
    el('undo').disabled = !undo.length;
    el('clear').disabled = !marks.length;
    el('export').disabled = !records.size && !dirty;
    input.disabled = missing || player.seeking;
    el('count').textContent = String(records.size);
    scrub.max = String(player.duration || 1);
    scrub.value = String(player.currentTime);
    el('clock').textContent = player.currentTime.toFixed(2) + ' / ' + (player.duration || 0).toFixed(2);
    el('play').textContent = player.paused ? '▶ 再生' : 'Ⅱ 停止';
  }
  function pins() {
    const rail = el('pins');
    rail.replaceChildren();
    if (!player.duration) return;
    function pin(time, name, seed) {
      const b = button('',()=>seek(time,true),seed?'seed':'');
      b.title = name + '　' + clock(time);
      b.setAttribute('aria-label',b.title);
      b.style.left = Math.min(100,100*time/player.duration) + '%';
      rail.append(b);
    }
    if (seeded()) pin(seeded().timeSec,'分析時の注釈',true);
    for (const mark of current()) pin(mark.ms/1000,'記録した指示',false);
  }
  function savedList() {
    const list = el('saved');
    list.replaceChildren();
    for (const record of entries()) {
      const c = clips[record.clip], row = document.createElement('div');
      row.className = 'studio-record';
      const jump = button(c.ts + '　+' + clock(record.ms/1000) + '　' + (record.note || '図形 ' + record.shapes.length + '件'),
        () => load(c.id,record.ms/1000));
      const remove = button('削除',() => {
        const selected = c===clip && recordAt(at)===record;
        records.delete(key(record.clip,record.ms));
        if (selected) restore();
        savedList();
      });
      remove.setAttribute('aria-label',c.ts + '　+' + clock(record.ms/1000) + ' の記録を削除');
      row.append(jump,remove); list.append(row);
    }
    if (!list.children.length) list.textContent='このレポートに追加した記録はありません。';
    updateControls(); pins();
  }
  function commit() {
    const note = input.value.trim();
    if (!dirty) return true;
    const id = clipIndex(clip.id), old = recordAt(at);
    const ms = old?.ms ?? at;
    if (marks.length || note) records.set(key(id,ms),{clip:id,ms,note,shapes:marks});
    else records.delete(key(id,ms));
    dirty = false;
    savedList();
    return Boolean(marks.length || note);
  }
  function restore() {
    at = Math.round(player.currentTime*1000);
    const record = recordAt(at);
    dirty = false; drawing = null; undo = [];
    marks = record?.shapes || []; previousNote = input.value = record?.note || '';
    updateControls(); draw();
  }
  el('save').onclick = () => {
    if (!dirty && !recordAt(at)) return notify('図形を描くか、コメントを入力してください。');
    const saved = commit();
    notify(saved ? 'この画面に記録しました。閉じる前に「指示を保存」で書き出せます。' : 'この時刻の記録を削除しました。');
    show('saved');
  };
  function guide() {
    const host = el('guide'), title = document.createElement('h3'), links = document.createElement('div');
    title.textContent = clip.ts + '　' + clip.title;
    host.replaceChildren(title);
    const anno = seeded();
    if (anno) {
      const text = [anno.note,...anno.spaceCards.map(s=>s.space || s.play),...anno.shapes.map(s=>s.label)].filter(Boolean);
      const jump = button('◆ +' + clock(anno.timeSec) + '　' + (text[0] || '分析時の注釈を確認'),()=>seek(anno.timeSec,true),'cue');
      host.append(jump);
    }
    links.className = 'guide-links';
    for (const [label,id] of [['← 前',-1],['次 →',1]]) {
      const index = (clipIndex(clip.id)+id+clips.length)%clips.length;
      if (clips.length>1) links.append(button(label,()=>load(clips[index].id)));
    }
    const scene = REP3D_SCENES.find(s=>s.clipId===clip.id);
    if (scene) {
      const b = button('3D空間',()=>{sceneId=scene.id; mode='3d'; switchReportTab('3d');});
      links.append(b);
    }
    host.append(links);
    for (const [label, text] of [['観察',clip.observation],['解釈',clip.interpretation],['練習への提案',clip.practice]]) {
      if (!text) continue;
      const box = document.createElement('div'), h = document.createElement('h4'), p = document.createElement('p');
      box.className = 'guide-field'; h.textContent = label; p.textContent = text;
      box.append(h,p); host.append(box);
    }
  }
  function seek(time, selectWatch = false) {
    if (!Number.isFinite(player.duration)) return;
    commit(); player.pause();
    el('cue').hidden = true;
    if (selectWatch) chooseTool('watch');
    previous = player.currentTime = Math.min(player.duration, Math.max(0,time));
    if (!player.seeking) restore();
  }
  function toggle() {
    if (!player.paused) return player.pause();
    if (player.readyState < 2) return;
    commit(); pausePair(); chooseTool('watch');
    if (player.ended) player.currentTime = 0;
    previous = player.currentTime;
    player.play().catch(()=>notify('動画を読み込んでからもう一度お試しください。'));
  }
  el('resume').onclick = el('play').onclick = player.onclick = toggle;
  el('dismiss').onclick = () => { el('cue').hidden = true; };
  el('forward').onclick = () => seek(player.currentTime+3);
  el('back').onclick = () => seek(player.currentTime-3);
  scrub.oninput = () => seek(Number(scrub.value));
  el('rate').onchange = () => { player.defaultPlaybackRate = player.playbackRate = Number(el('rate').value); };
  el('stop').onclick = () => {
    stopAtMarks = !stopAtMarks;
    el('stop').setAttribute('aria-pressed',String(stopAtMarks));
  };
  player.ontimeupdate = () => {
    const t = player.currentTime;
    if (stopAtMarks && !player.paused && !player.seeking) {
      const times = current().map(r=>r.ms/1000);
      if (seeded()) times.push(seeded().timeSec);
      const next = times.sort((a,b)=>a-b).find(s=>s>previous+.001 && s<=t);
      if (next!=null) {
        const record = recordAt(Math.round(next*1000));
        const msg = record?.note || (next===seeded()?.timeSec ? seeded().note : '') || '図形を確認';
        seek(next,true);
        el('caption').textContent = clock(next) + '　' + msg;
        el('cue').hidden = false;
        return;
      }
    }
    previous = t; updateControls();
  };
  player.onloadedmetadata = () => {
    sizeCanvas(); pins();
    if (target!=null) player.currentTime = Math.min(target,player.duration);
    target = null;
  };
  player.onloadeddata = player.onseeked = () => { previous=player.currentTime; restore(); };
  player.onplay = () => { pausePair(); draw(); updateControls(); };
  player.onpause = () => {
    if (!player.paused || !player.hasAttribute('src') || player.seeking) return;
    if (!dirty) restore();
    updateControls();
  };
  player.onseeking = () => { draw(); updateControls(); };
  player.onerror = () => {
    if (player.error && active) {
      notify('映像がありません。映像付きZIPを展開して開いてください。');
      updateControls();
    }
  };
  for (const c of clips) {
    const b = button('',()=>load(c.id),'queue-item'), image = document.createElement('img');
    image.loading = 'lazy'; image.src = 'thumbs/' + c.id + '.jpg'; image.alt = '';
    image.onerror = () => { image.hidden = true; };
    const span = document.createElement('span'), small = document.createElement('small');
    span.textContent = c.title; small.textContent = c.ts+'　'+c.dur;
    b.append(image,small,span); el('queue').append(b);
  }
  function load(id, time) {
    const next = clips.find(c=>c.id===id);
    if (!next) return;
    commit(); pausePair(); player.pause();
    clip = next; dirty = false; marks = []; undo = []; previousNote = input.value = '';
    chooseTool('watch');
    const t = time ?? seeded()?.timeSec ?? 0;
    if (player.getAttribute('src')==='clips/'+id+'.mp4' && Number.isFinite(player.duration)) {
      seek(t);
    } else {
      target = t;
      player.poster = 'thumbs/'+id+'.jpg';
      player.src = 'clips/'+id+'.mp4';
    }
    el('title').textContent = clip.ts+'　'+clip.title;
    [...el('queue').children].forEach((b,i)=>b.setAttribute('aria-pressed',String(clips[i]===clip)));
    guide(); savedList(); show('guide');
    notify('追加した指示は、閉じる前にファイルへ保存できます。');
  }

  function download(blob,name) {
    if (!blob) return notify('ファイルを作成できませんでした。');
    const link = document.createElement('a'), url = URL.createObjectURL(blob);
    link.href = url; link.download = name; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  el('image').onclick = () => {
    player.pause();
    if (player.readyState < 2 || player.seeking) return notify('表示する瞬間を選んでください。');
    if (!dirty) restore();
    draw();
    const out = document.createElement('canvas');
    out.width = canvas.width; out.height = canvas.height;
    const g = out.getContext('2d');
    g.drawImage(player,0,0,out.width,out.height);
    g.drawImage(canvas,0,0);
    const name = 'frame-'+(clipIndex(clip.id)+1)+'-'+Math.round(player.currentTime*1000);
    try {
      out.toBlob(blob=>download(blob,name+'.png'));
      notify('この瞬間の映像と図形をPNGに書き出しました。');
    } catch {
      // A file:// movie may be opaque to canvas. Preserve the browser's origin policy.
      if (!marks.length && !sameMoment()) return notify('このブラウザでは元映像を書き出せません。ADE内で開いてください。');
      canvas.toBlob(blob=>download(blob,name+'-overlay.png'));
      notify('このブラウザでは映像の書き出しが制限されるため、図形のみを透過PNGにしました。');
    }
  };
  el('export').onclick = () => {
    commit();
    if (!records.size) return notify('保存する指示がありません。');
    download(encode(entries()),'clip-drawings.json');
    notify('指示をJSONに書き出しました。映像は含みません。');
  };
  function validate(raw) {
    const {schema:version,source,records:items} = JSON.parse(raw);
    if (version!==schema || source!==root.dataset.source || !Array.isArray(items) || items.length>maxRecords) throw Error();
    const rows = new Map();
    for (const item of items) {
      const {clip,ms,note,shapes} = item;
      if (!Number.isInteger(clip) || !clips[clip]) throw Error();
      const end = clips[clip].seconds;
      if (!Number.isInteger(ms) || ms<0 ||
          ms>(end!=null ? Math.ceil(end*1000)+100 : 86400000) ||
          typeof note!=='string' || note.length>300 || !Array.isArray(shapes) || shapes.length>64) throw Error();
      const clean = shapes.map(({kind,color,points,text}) => {
        if (!tools.includes(kind) || kind==='watch' || !colors.includes(color) ||
            !Array.isArray(points) || points.length<2 || points.length>(kind==='pen'?512:2) ||
            !points.every(p=>Array.isArray(p) && p.length===2 && p.every(x=>Number.isFinite(x) && x>=0 && x<=1)) ||
            (kind==='text' && (typeof text!=='string' || text.length>80))) throw Error();
        return kind==='text' ? {kind,color,points,text} : {kind,color,points};
      });
      if (rows.has(key(clip,ms))) throw Error();
      rows.set(key(clip,ms),{clip,ms,note,shapes:clean});
    }
    return rows;
  }
  el('import').onclick = () => el('file').click();
  el('file').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      if (file.size>maxBytes) return notify('4 MB以内の指示ファイルを選択してください。');
      const incoming = validate(await file.text());
      player.pause(); commit();
      const fresh = [...incoming].filter(([k])=>!records.has(k));
      if (records.size+fresh.length>maxRecords || encode([...entries(),...fresh.map(([,r])=>r)]).size>maxBytes) {
        return notify('記録の上限を超えるため追加できません。保存済みの指示を確認してください。');
      }
      for (const [k,r] of fresh) records.set(k,r);
      savedList(); restore(); show('saved');
      notify(fresh.length+'件を読み込みました。同じ時刻にある記録は残しました。');
    } catch {
      notify('読み込めません。この映像セットから保存した指示JSONを選択してください。');
    } finally { e.target.value=''; }
  };
  let resume;
  function refresh() {
    const visible = !byId('panel-clips').hidden && !compare?.open;
    if (visible === active) return;
    active = visible;
    el('tools').hidden = root.hidden = !visible;
    if (visible) load(clip.id,resume);
    else {
      commit(); resume = player.currentTime; player.pause();
      player.removeAttribute('src'); player.load();
    }
  }
  function open(id,time) {
    if (compare) compare.open = false;
    if (!active) {
      clip = clips.find(c=>c.id===id) || clip;
      resume = time;
    } else load(id,time);
    switchReportTab('clips');
    (heading || root).scrollIntoView({block:'nearest'});
    root.querySelector('[data-tool=watch]').focus({preventScroll:true});
  }
  compare?.addEventListener('toggle',refresh);
  return {refresh,open,pause:()=>player.pause()};
}
