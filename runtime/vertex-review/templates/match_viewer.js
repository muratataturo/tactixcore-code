// ADE's embedded report deliberately has no modal or print permission.
const printReport = byId('print-report');
if (printReport && window.self === window.top && location.protocol === 'file:') {
  printReport.hidden = false;
  printReport.onclick = async () => {
    printReport.disabled = true;
    try {
      // Hidden tabs use lazy thumbnails. Wait for them before printing.
      await Promise.allSettled([...document.querySelectorAll('main img[src]')].map(img => {
        img.loading = 'eager';
        return img.decode();
      }));
      window.print();
    } finally {
      printReport.disabled = false;
    }
  };
}
const meetingFile = document.querySelector('.meeting-save a');
if (meetingFile && location.protocol === 'file:') {
  // Already present next to index.html in the extracted report. file: URLs
  // can have unique origins, so a browser may ignore the download attribute.
  meetingFile.removeAttribute('download');
  meetingFile.target = '_blank';
  meetingFile.rel = 'noopener';
  meetingFile.textContent = '図解シートを開く ↗';
}
const dialog = byId('vv'), video = byId('vv-video'), overlay = byId('overlay');
const openClip = (() => {
  const scrub = byId('vv-scrub'), note = byId('vv-note'), shot = byId('vv-moment'), lead = byId('vv-lead');
  const spaces = byId('vv-spaces'), info = byId('vv-space-detail'), play = byId('vv-play');
  const topics = [...dialog.querySelectorAll('[data-topic]')];
  const timeline = CLIPS.map(c => c.id);
  const byClip = new Map(CLIPS.map(clip => [clip.id, clip]));
  let clip, selected, guide, anchor, pending, stop, timer, reading = 'observation';
  video.controls = false;
  // Use the letterbox for controls when there is room. Keep the frame
  // centered in the whole playback column without covering the bottom line.
  const stage = video.parentElement, controls = dialog.querySelector('.vv-controls');
  function centerFrame() {
    const extra = stage.parentElement.clientHeight - controls.offsetHeight;
    const height = video.clientWidth * video.videoHeight / video.videoWidth;
    const inset = video.videoWidth && !video.error && getComputedStyle(stage).flexGrow !== '0'
      ? Math.max(0,Math.min(controls.offsetHeight, extra - height)) : 0;
    stage.style.marginTop = inset + 'px';
  }
  const layout = new ResizeObserver(centerFrame);
  layout.observe(stage.parentElement);
  layout.observe(controls);
  function clock(s) {
    return String(Math.floor(s/60)).padStart(2,'0') + ':' + String(Math.floor(s%60)).padStart(2,'0');
  }
  const stamp = t => '+' + t.toFixed(2).replace(/\.?0+$/, '') + '秒';
  function setText(id, text) {
    const el = byId(id);
    el.hidden = !text;
    el.textContent = text || '';
  }
  function updateClock() {
    const duration = Number.isFinite(video.duration) ? video.duration : clip?.seconds || 0;
    const t = Math.min(video.currentTime, duration);
    shot.setAttribute('aria-pressed',String(clip?.event != null && video.paused && !video.seeking &&
      !video.error && video.readyState >= 2 && Math.abs(t - clip.event) < .08));
    const hundredths = Math.round(t*100);
    const elapsed = video.paused ? clock(hundredths/100) + '.' + String(hundredths%100).padStart(2,'0') : clock(t);
    byId('vv-time').textContent = elapsed + ' / ' + clock(duration);
    scrub.disabled = !duration || !!video.error;
    scrub.max = duration || 1;
    scrub.value = t;
    scrub.setAttribute('aria-valuetext', stamp(t));
    scrub.style.setProperty('--t', (duration ? t*100/duration : 0) + '%');
    for (const [id, time] of [['vv-tick',clip?.annotation?.timeSec], ['vv-shot',clip?.event]]) {
      const mark = byId(id);
      mark.hidden = time == null || time >= duration || !!video.error;
      if (!mark.hidden) mark.style.left = (time*100/duration) + '%';
    }
  }
  function paint() {
    const visible = paintFrame(video, overlay, clip.annotation, selected);
    note.setAttribute('aria-pressed', String(visible));
    for (const key of spaces.children) key.setAttribute('aria-pressed', String(visible && key.value === selected?.key));
    setText('vv-space-detail', visible && selected?.detail);
  }
  function clearInk() {
    overlay.hidden = true;
    note.setAttribute('aria-pressed','false');
    for (const key of spaces.children) key.setAttribute('aria-pressed','false');
    info.hidden = true;
  }
  function stopGuide() {
    clearTimeout(timer);
    stop = null;
    lead.setAttribute('aria-pressed','false');
    lead.textContent = '直前→静止';
    lead.title = '注目箇所の直前から再生し、印の瞬間に止める';
  }
  function seek(time, autoplay = false, freeze = null, highlight = null) {
    stopGuide();
    selected = highlight;
    clearInk();
    if (video.readyState < 1) {
      pending = { time, autoplay, freeze, highlight };
      return;
    }
    pending = null;
    if (!autoplay) video.pause();
    video.currentTime = Math.min(video.duration, Math.max(0,time));
    if (freeze != null && time < freeze) {
      stop = freeze;
      lead.setAttribute('aria-pressed','true');
      lead.textContent = stamp(freeze) + ' で静止';
    }
    updateClock();
    if (autoplay) {
      const owner = clip;
      video.play().catch(() => {
        if (owner === clip && video.paused && !video.error && dialog.open && stop === freeze && freeze != null) seek(freeze);
      });
    } else if (!video.seeking) paint();
  }
  function checkStop() {
    clearTimeout(timer);
    if (stop == null || video.paused || video.seeking || !dialog.open) return;
    const delay = (stop - video.currentTime) / video.playbackRate;
    if (delay <= .018) seek(stop);
    else timer = setTimeout(checkStop, Math.max(14, Math.min(delay*960,250)));
  }
  function runUp() {
    if (anchor == null) return;
    if (stop != null || anchor <= 0) return seek(anchor);
    // The shot can precede the annotation. In guided playback include both
    // when possible and stop on the frame the analyst actually marked.
    const from = Math.max(0, Math.min(clip.event ?? anchor, anchor) - 3);
    seek(from, true, anchor);
  }
  function selectTopic(name) {
    for (const tab of topics) {
      const on = tab.dataset.topic === name;
      tab.setAttribute('aria-pressed', String(on));
      byId(tab.dataset.topic).hidden = !on;
    }
  }
  for (const tab of topics) tab.onclick = () => { reading = tab.dataset.topic; selectTopic(reading); };
  function describe() {
    const anno = clip.annotation;
    const review = MEETING[guide];
    const keys = spaceKey(anno);
    const label = review?.label || '注目ポイント';
    setText('vv-heading', anno ? label + '　注釈 ' + stamp(anno.timeSec) : label);
    setText('vv-focus', review?.title);
    setText('annotation', anno?.note);
    byId('vv-watch').hidden = !review && !anno?.note && !keys.length;
    spaces.replaceChildren();
    for (const item of keys) {
      const b = document.createElement('button');
      b.value = item.key;
      b.style.setProperty('--swatch', inkColor(item.shape.color));
      const pin = document.createElement('b');
      pin.textContent = item.number;
      b.append(pin, item.title);
      b.setAttribute('aria-pressed','false');
      b.onclick = () => seek(anno.timeSec, false, null, !overlay.hidden && selected === item ? null : item);
      spaces.append(b);
    }
    byId('observation').textContent = clip.observation;
    byId('interpretation').textContent = clip.interpretation || '';
    const drill = byId('practice');
    drill.replaceChildren();
    if (review) {
      for (const [label,text] of [['声かけ',review.cue],['メニュー',review.drill],['成功条件',review.goal]]) {
        if (!text) continue;
        const title = document.createElement('b');
        title.textContent = label;
        drill.append(title,text);
      }
    }
    if (!drill.textContent) drill.textContent = clip.practice || '';
    for (const tab of topics) tab.hidden = !byId(tab.dataset.topic).textContent;
    const topic = review ? 'practice' : reading;
    selectTopic(byId(topic).textContent ? topic : 'observation');
    const related = byId('related-actions');
    related.replaceChildren();
    for (const item of clip.actions || []) {
      if (review && item.id !== review.action) continue;
      const button = document.createElement('button');
      button.dataset.action = item.id;
      button.textContent = review ? 'この練習の詳細を見る →' : '練習へ　' + item.title + ' →';
      related.append(button);
    }
    related.hidden = !related.childElementCount;
    dialog.querySelector('.vv-scroll').scrollTop = 0;
  }

  function configureMarks() {
    const anno = clip.annotation;
    anchor = anno?.timeSec ?? clip.event;
    note.hidden = !anno;
    if (anno) note.textContent = '注釈 ' + stamp(anno.timeSec);
    shot.hidden = clip.event == null;
    if (!shot.hidden) shot.textContent = clip.eventLabel + ' ' + stamp(clip.event);
    if (anno && clip.event != null && clip.event < anno.timeSec) note.before(shot);
    else shot.before(note);
    shot.title = clip.eventLabel + 'の時刻で止める';
    lead.hidden = !anchor;
    for (const key of spaces.children) key.disabled = false;
    play.disabled = false;
    byId('media-error').hidden = true;
  }

  function open(id, {group, step, pin, marked, kick, playlist} = {}) {
    if (!byClip.has(id)) return;
    pair.pause();
    studio?.pause();
    if (viewerFrame?.hasAttribute('src')) {
      viewerFrame.contentWindow.postMessage({type:'vertex-pause'}, location.protocol === 'file:' ? '*' : location.origin);
    }
    stopGuide();
    pending = null;
    video.pause();
    clip = byClip.get(id);
    guide = step;
    selected = null;
    clearInk();
    const guided = !!MEETING[guide];
    const sequence = playlist || (group ? group.split(' ') : timeline);
    const pos = guided ? step : sequence.indexOf(id);
    const total = guided ? MEETING.length : sequence.length;
    const count = (pos+1) + ' / ' + total;
    const context = group ? '共通映像 ' + count : clip.context;
    setText('vv-ts', clip.ts + (clip.dur ? ' · ' + clip.dur : ''));
    setText('vv-name', clip.title + '　' + context);
    setText('vv-series', guided ? 'チームミーティング' : 'MATCH CLIP VIEWER');
    setText('vv-counter', count);
    const prev = byId('vv-prev'), next = byId('vv-next');
    prev.parentElement.hidden = total < 2;
    const move = delta => {
      const target = (pos + total + delta) % total;
      if (guided) meeting(target);
      else open(sequence[target], {group, playlist, kick});
    };
    prev.textContent = guided ? '← 前のテーマ' : '← 前の映像';
    next.textContent = guided ? (pos + 1 === total ? '最初のテーマへ' : '次のテーマ →') : '次の映像 →';
    prev.onclick = () => move(-1);
    next.onclick = () => move(1);
    describe();
    configureMarks();
    const matching = REP3D_SCENES.find(s => s.clipId === id);
    for (const key of ['3d','lab']) {
      const b = byId('vv-' + key);
      b.hidden = !matching || (key === 'lab' && !LAB_PATH);
      b.onclick = () => {
        dialog.close();
        sceneId = matching.id;
        zoneByScene.set(sceneId, !overlay.hidden && selected ? selected.number : null);
        mode = key;
        switchReportTab('3d');
      };
    }
    if (!dialog.open) dialog.showModal();
    video.poster = 'thumbs/' + id + '.jpg';
    video.src = 'clips/' + id + '.mp4';
    video.load();
    syncPlay();
    video.defaultPlaybackRate = video.playbackRate = Number(byId('vv-rate').value);
    updateClock();
    const button = spaces.children[pin-1];
    if (button) button.click();
    else if (kick && clip.event != null) {
      if (clip.event > 0) seek(clip.event - 3, true, clip.event);
      else seek(0);
    } else if ((guided || marked) && anchor != null) runUp();
    else video.play().catch(() => {});
  }
  function meeting(i) {
    const item = MEETING[i];
    if (item) open(item.refs[0], {step:i});
  }
  for (const b of document.querySelectorAll('[data-meeting]')) b.onclick = () => meeting(Number(b.dataset.meeting));
  note.onclick = () => {
    if (selected || overlay.hidden) seek(clip.annotation.timeSec);
    else clearInk();
  };
  lead.onclick = runUp;
  shot.onclick = () => seek(clip.event);
  scrub.oninput = () => seek(Number(scrub.value), !video.paused);
  function toggle() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }
  video.onclick = play.onclick = toggle;
  const wide = byId('vv-wide'), sound = byId('vv-sound');
  function expand(on) {
    dialog.classList.toggle('is-wide', on);
    wide.setAttribute('aria-pressed',String(on));
    wide.setAttribute('aria-label', on ? '解説も表示' : '映像を拡大');
  }
  wide.onclick = () => expand(!dialog.classList.contains('is-wide'));
  sound.onclick = () => {
    video.muted = !video.muted;
    sound.classList.toggle('muted',video.muted);
    sound.setAttribute('aria-label',video.muted ? '音声を戻す' : '消音');
  };
  byId('vv-rate').onchange = () => {
    video.defaultPlaybackRate = video.playbackRate = Number(byId('vv-rate').value);
    checkStop();
  };
  byId('vv-back').onclick = () => seek(video.currentTime-3, !video.paused);
  byId('vv-forward').onclick = () => seek(video.currentTime+3, !video.paused);
  byId('vv-close').onclick = () => dialog.close();
  byId('vv-edit').onclick = () => {
    const time = video.currentTime;
    dialog.close();
    studio?.open(clip.id, time);
  };
  dialog.addEventListener('cancel', e => {
    if (dialog.classList.contains('is-wide')) { e.preventDefault(); expand(false); }
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    stopGuide();
    expand(false);
    pending = null;
    video.pause(); video.removeAttribute('src'); video.load(); clearInk();
  });
  video.addEventListener('error', () => {
    if (!dialog.open || !video.error || !video.hasAttribute('src')) return;
    stopGuide();
    pending = null;
    clearInk();
    byId('media-error').hidden = false;
    centerFrame();
    lead.hidden = note.hidden = shot.hidden = true;
    for (const key of spaces.children) key.disabled = true;
    play.disabled = scrub.disabled = true;
    updateClock();
    syncPlay();
  });
  video.addEventListener('loadedmetadata', () => {
    if (!dialog.open || !clip) return;
    configureMarks();
    centerFrame();
    updateClock();
    if (pending) seek(pending.time, pending.autoplay, pending.freeze, pending.highlight);
  });
  video.addEventListener('timeupdate', updateClock);
  video.addEventListener('ended', () => { if (stop != null) seek(stop); });
  function syncPlay() {
    play.classList.toggle('playing', !video.paused);
    play.setAttribute('aria-label',video.paused ? '再生' : '一時停止');
  }
  video.addEventListener('play', () => {
    if (video.paused) return;
    clearInk();
    syncPlay();
  });
  video.addEventListener('playing',checkStop);
  video.addEventListener('seeking',clearInk);
  video.addEventListener('seeked', () => {
    if (!dialog.open) return;
    updateClock();
    if (video.paused) paint();
    else checkStop();
  });
  video.addEventListener('loadeddata', () => { if (dialog.open && video.paused) paint(); });
  video.addEventListener('pause', () => {
    if (!video.paused) return;
    stopGuide();
    updateClock();
    syncPlay();
  });
  new ResizeObserver(() => { if (dialog.open && !overlay.hidden) paint(); }).observe(video);
  return open;
})();
