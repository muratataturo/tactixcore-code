import { h, button, tool, empty, ask, modal, copy, markdown, readingView, notify, showError, storageGet, storageSet, skipShortcut } from './render.mjs';
import { icon } from './icons.mjs';
import { editor, source, selection } from './source.mjs';
import { countLines, buildDiffRows, diffInlineLines, capDiffParts } from './text.mjs';

const base = path => path.split('/').at(-1);
const parent = path => path.split('/').slice(0, -1).join('/');
function heading(label, ...items) {
  return h('div', 'line-title', h('h2', '', label), h('span', 'push'), items);
}
function syntaxButton(ctx, path, target, disabled) {
  return /\.(?:[cm]?js|json)$/i.test(path) && tool('構文チェック', 'activity', async () => {
    await ctx.action('syntax', target);
    ctx.chat();
  }, 'tool', { disabled });
}

export async function filesPanel(ctx, s, draw) {
  if (s.file) {
    const file = s.file;
    s.openFiles = Array.isArray(s.openFiles) ? s.openFiles : [];
    if (!s.openFiles.includes(file.path)) {
      s.openFiles.push(file.path);
      if (s.openFiles.length > 6) s.openFiles.shift();
    }
    const canPreview = /\.mdx?$/i.test(file.path);
    const isMatch = /\.json$/i.test(file.path) && file.text.includes('tactixcore-shots/v1');
    const canChange = !ctx.thread().running && !ctx.thread().archived;
    async function openTab(path) {
      if (s.draft !== undefined && s.draft !== file.text && !await ask({
        title: '未提案の編集を破棄しますか？', detail: file.path, submit: '破棄して切り替え'
      })) return;
      s.draft = undefined;
      s.file = await ctx.query('file', { path });
      s.line = undefined;
      s.preview = true;
      draw();
    }
    async function closeTab(path, e) {
      e.stopPropagation();
      if (file.path === path && s.draft !== undefined && s.draft !== file.text && !await ask({
        title: '未提案の編集を破棄しますか？', detail: file.path, submit: '破棄して閉じる'
      })) return;
      s.openFiles = s.openFiles.filter(p => p !== path);
      if (file.path === path) {
        s.draft = undefined;
        if (s.openFiles.length) {
          s.file = await ctx.query('file', { path: s.openFiles.at(-1) });
          s.line = undefined;
          s.preview = true;
          draw();
          return;
        }
        s.file = null;
        s.line = undefined;
        draw();
      } else draw(true);
    }
    const tabBar = s.openFiles.length > 1 && (() => {
      const bar = h('div', 'open-file-tabs',
        s.openFiles.map(p => h('div', {
          class: 'open-file-tab' + (p === file.path ? ' active' : ''),
          'data-path': p,
          onauxclick: e => {
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
              void closeTab(p, e);
            }
          }
        },
        h('button', { type: 'button', class: 'truncate', title: p, onclick: () => p !== file.path && openTab(p) }, base(p)),
        tool('タブを閉じる', 'close', e => closeTab(p, e), 'tool mini-xs'))));
      requestAnimationFrame(() => {
        if (!bar.isConnected) return;
        bar.querySelector('.open-file-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
      return bar;
    })();
    async function submit() {
      if (!canChange) return;
      const input = { path: file.path, sha: file.sha, text: s.draft };
      await ctx.action('draft', input);
      s.draft = undefined;
      ctx.open('changes', { change: ctx.thread().changes.at(-1).id });
    }
    async function leave() {
      if (s.draft !== undefined && s.draft !== file.text && !await ask({
        title: '未提案の編集を破棄しますか？', detail: file.path, submit: '破棄して戻る'
      })) return;
      s.draft = undefined;
      s.file = null;
      s.line = undefined;
      draw();
    }
    const editable = s.draft !== undefined;
    return h('div', 'file-page',
      tabBar,
      h('div', 'subnav', tool('一覧に戻る', 'back', leave), h('b', { title: file.path }, base(file.path)),
        h('span', 'push'), !editable && canPreview && button(s.preview ? 'ソース' : 'プレビュー', null,
          () => { s.preview = !s.preview; draw(); }, 'text-btn'),
        !editable && syntaxButton(ctx, file.path, { path: file.path, sha: file.sha }, !canChange),
        tool('内容をコピー', 'copy', () => copy(editable ? s.draft : file.text)),
        !editable && button('編集', 'edit', () => { s.draft = file.text; draw(); }, 'btn compact', { disabled: !canChange })),
      h('div', 'file-info', file.path, h('span', 'push'),
        Number.isInteger(s.line) && s.line > 0 && h('span', 'badge', 'L' + s.line),
        file.sha?.slice(0, 8) ?? '新規'),
      editable ? editor(s.draft, text => { s.draft = text; }, submit)
        : canPreview && s.preview ? h('div', 'doc-scroll', markdown(file.text)) : source(file, s.line),
      h('div', 'bottom-bar',
        editable ? [button('キャンセル', null, async () => {
          if (s.draft !== file.text && !await ask({ title: '編集を取り消しますか？', detail: file.path, submit: '破棄する' })) return;
          s.draft = undefined;
          if (!file.sha) s.file = null;
          draw();
        }), h('span', 'push'), button('差分を確認', 'diff', submit, 'btn primary', { disabled: !canChange })]
          : [isMatch && button('コート / ピッチで開く', 'pitch', async () => {
            if (s.video?.marks.size && !await ask({ title: '試合記録を切り替えますか？',
              detail: '別の試合を開くと、映像内の未保存の時刻は破棄されます。', submit: '切り替える' })) return;
            await ctx.action('match', { path: file.path, sha: file.sha });
            ctx.open('pitch', { half: 0, focus: null });
          }, 'btn primary', { disabled: !canChange }), h('span', 'push'),
          !(canPreview && s.preview) && tool('選択行を引用', 'thread', () => {
            const excerpt = selection(file);
            if (excerpt) ctx.quote(excerpt, 'このコードをレビューし、改善点を教えてください。');
            else notify('ファイル内で引用したい範囲を選択してください。');
          }, 'tool', { disabled: ctx.thread().archived, onmousedown: e => e.preventDefault() }),
          button('会話に添付', 'clip', () => ctx.attach(file), 'btn', { disabled: !canChange || !ctx.info().providerAvailable })]));
  }
  async function navigate(path) {
    s.directory = path;
    s.filter = '';
    s.offset = 0;
    draw();
  }
  const path = s.directory;
  const entries = await ctx.query('browse', { path, filter: s.filter, offset: s.offset });
  const list = h('div', 'file-list');
  function renderList({ items, total }) {
    // Index Git status codes once per folder render instead of O(N*M) linear scans (orca #74022).
    const gitFiles = ctx.state().git?.files;
    const gitCodeByPath = gitFiles?.length ? new Map(gitFiles.map(f => [f.path, f.code])) : null;
    list.replaceChildren(...(items.length ? items.map(file => h('button', { class: 'file-item',
      onclick: async () => {
        if (file.directory) return navigate(file.path);
        const result = await ctx.query('file', { path: file.path });
        s.file = result;
        s.line = undefined;
        s.preview = true;
        draw();
      } }, icon(file.directory ? 'folder' : /\.(mjs|jsx?|tsx?|py|css|html|json)$/i.test(file.path) ? 'code' : 'file'),
    h('span', 'truncate', base(file.path)), h('span', 'push'),
    file.directory ? icon('right', 13) : h('small', '', gitCodeByPath?.get(file.path) ?? '')))
      : [h('p', 'muted', '表示できるファイルがありません。')]));
    const offset = s.offset || 0;
    const go = delta => { s.offset = offset + delta; draw(); };
    if (total > 200 || offset) list.append(h('div', 'actions', tool('前の200件', 'left', () => go(-200), 'tool', { disabled: !offset }),
      (offset + 1) + '–' + (offset + items.length) + ' / ' + total, tool('次の200件', 'right', () => go(200), 'tool',
        { disabled: offset + items.length >= total })));
  }
  renderList(entries);
  let searchTimer, searchSeq = 0;
  function search(e) {
    s.offset = 0;
    s.filter = e.target.value;
    const filter = s.filter;
    const reqId = ++searchSeq;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      if (reqId !== searchSeq || !list.isConnected) return;
      try {
        const result = await ctx.query('browse', { path, filter });
        if (reqId === searchSeq && filter === s.filter && list.isConnected) renderList(result);
      } catch (error) { showError(error); }
    }, 120);
  }
  return h('div', 'pane-content', heading('ファイル', tool('再読み込み', 'refresh', () => draw()),
    tool('新しいファイル', 'plus', async () => {
      const name = await ask({ title: '新しいファイル', initial: path ? path + '/' : '', placeholder: 'notes/report.md',
        detail: '作業領域からの相対パスを指定します。変更を承認するまで書き込みません。', submit: '編集を始める' });
      if (name) {
        s.file = { path: name, text: '', sha: null };
        s.draft = '';
        draw();
      }
    }, 'tool', { disabled: ctx.thread().archived || !!ctx.thread().running })),
  h('div', 'crumb', path && tool('上のフォルダ', 'back', () => navigate(parent(path))),
    button(ctx.info().project, 'folder', () => navigate(''), 'text-btn'), path && h('span', 'truncate', '/ ' + path)),
  h('label', 'filter', icon('search'), h('input', { type: 'search', value: s.filter, placeholder: 'このフォルダを検索',
    'aria-label': 'ファイルの絞り込み', oninput: search,
    onkeydown: e => {
      if (skipShortcut(e)) return;
      if (e.key === 'Escape' && e.target.value) {
        e.preventDefault();
        e.target.value = '';
        search(e);
      }
    } })), list);
}

function lineNumbers(start, count) {
  if (count > 8000 || count <= 0) return '';
  let out = String(start);
  for (let j = 1; j < count; j++) out += '\n' + (start + j);
  return out;
}

function renderDiffBody(text, lineSegs, trailingNewline, markClass) {
  if (!lineSegs) return text;
  const out = [];
  for (let i = 0; i < lineSegs.length; i++) {
    const segs = lineSegs[i];
    for (let j = 0; j < segs.length; j++) {
      const seg = segs[j];
      out.push(seg.changed ? h('mark', markClass, seg.text) : seg.text);
    }
    if (i < lineSegs.length - 1 || trailingNewline) out.push('\n');
  }
  return out;
}

function diffView(parts, onReview, hunkSelection, layout = 'unified') {
  const split = layout === 'split';
  const lines = h('div', split ? 'diff-scroll diff-split' : 'diff-scroll');
  const capped = capDiffParts(parts);
  const viewParts = capped.parts;
  const edits = [];
  const added = capped.added, removed = capped.removed;
  if (capped.truncated) {
    lines.append(h('div', 'diff-truncated', icon('info', 14),
      '大きな差分のため先頭 ' + capped.shownLines.toLocaleString('ja-JP')
      + ' 行まで表示しています（全体: ' + capped.totalLines.toLocaleString('ja-JP') + ' 行）。'));
  }
  const makeCheckbox = (partIndex, kind, startLine) => hunkSelection && h('input', {
    type: 'checkbox',
    class: 'chunk-check',
    checked: hunkSelection.selected.has(partIndex),
    'aria-label': (kind === 'add' ? '追加' : '削除') + '箇所（L' + startLine + '）を含める',
    onchange: e => {
      if (e.target.checked) hunkSelection.selected.add(partIndex);
      else hunkSelection.selected.delete(partIndex);
      hunkSelection.onChange();
    }
  });
  const makeReviewBtn = (kind, startLine, text) => onReview && tool('この箇所にレビューコメントを添えて引用', 'quote',
    () => onReview({ line: startLine, kind, text }), 'tool chunk-review');

  if (split) {
    const rows = buildDiffRows(viewParts);
    let prevWasSame = true;
    const renderSide = (side, kind, inlineSegs, trailingNewline) => {
      if (!side) return h('div', 'split-cell empty-cell');
      const isSame = kind === 'same';
      const prefix = kind === 'add' ? '+' : kind === 'remove' ? '−' : ' ';
      const markClass = kind === 'add' ? 'diff-word-add' : 'diff-word-del';
      return h('div', 'split-cell ' + kind,
        h('pre', 'numbers', lineNumbers(side.line, side.count)),
        h('pre', 'signs', (prefix + '\n').repeat(side.count)),
        h('pre', 'split-text', renderDiffBody(side.text, inlineSegs, trailingNewline, markClass)),
        !isSame && makeCheckbox(side.partIndex, kind, side.line),
        !isSame && makeReviewBtn(kind, side.line, side.text),
        !side.text.endsWith('\n') && h('small', '', '末尾に改行なし'));
    };
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const isSame = row.kind === 'same';
      const leftKind = isSame ? 'same' : 'remove';
      const rightKind = isSame ? 'same' : 'add';
      const inline = row.kind === 'change' ? diffInlineLines(row.left.text, row.right.text) : null;
      const rowEl = h('div', 'split-row ' + row.kind,
        renderSide(row.left, leftKind, inline?.left ?? null, inline?.trailingNewlineOld ?? false),
        renderSide(row.right, rightKind, inline?.right ?? null, inline?.trailingNewlineNew ?? false));
      lines.append(rowEl);
      if (!isSame && prevWasSame) edits.push(rowEl);
      prevWasSame = isSame;
    }
  } else {
    let old = 1, next = 1;
    let prevWasSame = true;
    const inlineByPart = new Map();
    for (let i = 0; i < viewParts.length - 1; i++) {
      if (viewParts[i].kind === 'remove' && viewParts[i + 1].kind === 'add') {
        const inline = diffInlineLines(viewParts[i].text, viewParts[i + 1].text);
        if (inline) {
          inlineByPart.set(i, { segs: inline.left, nl: inline.trailingNewlineOld, cls: 'diff-word-del' });
          inlineByPart.set(i + 1, { segs: inline.right, nl: inline.trailingNewlineNew, cls: 'diff-word-add' });
        }
        i++;
      }
    }
    for (let i = 0; i < viewParts.length; i++) {
      const part = viewParts[i];
      const n = countLines(part.text);
      const add = part.kind === 'add', remove = part.kind === 'remove';
      const isSame = !add && !remove;
      const startLine = add ? next : old;
      const prefix = add ? '+' : remove ? '−' : ' ';
      const inline = inlineByPart.get(i);
      const chunkEl = h('div', 'chunk ' + part.kind,
        h('pre', 'numbers', add ? '' : lineNumbers(old, n)), h('pre', 'numbers', remove ? '' : lineNumbers(next, n)),
        h('pre', 'signs', (prefix + '\n').repeat(n)),
        h('pre', '', inline ? renderDiffBody(part.text, inline.segs, inline.nl, inline.cls) : part.text),
        !isSame && makeCheckbox(i, part.kind, startLine),
        !isSame && makeReviewBtn(part.kind, startLine, part.text),
        !part.text.endsWith('\n') && h('small', '', '末尾に改行なし'));
      lines.append(chunkEl);
      // Collect hunk anchors during build instead of rescanning DOM children (orca #74019).
      if (!isSame && prevWasSame) edits.push(chunkEl);
      prevWasSame = isSame;
      if (!add) old += n;
      if (!remove) next += n;
    }
  }
  let pos = 0;
  const counter = h('span', 'num');
  function jump(index) {
    if (!edits.length) return;
    pos = (index + edits.length) % edits.length;
    const target = edits[pos];
    lines.scrollTop += target.getBoundingClientRect().top - lines.getBoundingClientRect().top - 70;
    counter.textContent = (pos + 1) + ' / ' + edits.length;
  }
  const controls = edits.length > 1 && h('div', 'hunks', tool('前の変更箇所', 'left', () => jump(pos - 1)),
    counter, tool('次の変更箇所', 'right', () => jump(pos + 1)));
  requestAnimationFrame(() => { if (lines.isConnected) jump(0); });
  return { lines, added, removed, controls };
}

const terms = { pending: '確認待ち', rejected: '却下済み', applied: '反映済み', reverted: '取消済み' };

const finding = {
  missing_evidence: '根拠が不足', opponent_scope_mismatch: '対戦相手の範囲が不一致',
  player_unconfirmed: '対象選手が未確認', stale_source: '出典が古い',
  inaccessible_source: '出典にアクセスできない', unsupported_evidence_review: '根拠の点検が必要'
};

async function reviewPanel(ctx, s, draw) {
  const exit = () => { if (s.candidate) s.candidate = null; else s.reviews = false; draw(); };
  const back = tool('候補の画面から戻る', 'back', exit);
  if (s.candidate) {
    const { summary, parts } = await ctx.query('review', { candidate: s.candidate });
    const { lines, controls } = diffView(parts);
    const detail = finding[summary.kind] + ' ・ ' + summary.evidence_count + ' 件の根拠';
    const cmd = 'soccer-harnessrouter review --playground "$PLAYGROUND" --candidate ' + summary.candidate_id;
    return h('div', 'file-page',
      h('div', 'subnav', back, h('b', 'truncate', summary.skill), h('span', 'push'), h('span', 'badge', '独立評価待ち')),
      h('div', 'file-info', detail, h('span', 'push'), controls, h('code', '', summary.candidate_id.slice(0, 8)),
        tool('候補 ID をコピー', 'copy', () => copy(summary.candidate_id))),
      lines, h('div', 'bottom-bar',
        button('変更点を引用', 'thread', () => {
          const addedText = [];
          for (let i = 0; i < parts.length; i++) if (parts[i].kind === 'add') addedText.push(parts[i].text);
          return ctx.quote(summary.skill + '　' + detail + '\n' + addedText.join('\n'),
            'この Skill 候補の改善効果を評価できるテストを提案してください。');
        }, 'text-btn', { disabled: ctx.thread().archived }),
        h('span', 'push'),
        ctx.info().demo ? h('small', 'muted', 'デモ用の候補') : button('Router の確認コマンド', 'copy', () => copy(cmd), 'btn compact',
          { title: 'PLAYGROUND を設定したシェルで使う確認コマンドをコピー' })));
  }
  const result = await ctx.query('reviews');
  return h('div', 'pane-content',
    h('div', 'line-title', back, h('h2', '', 'Skill の改善候補'), h('span', 'push'), tool('候補を再照合', 'refresh', () => draw())),
    h('div', 'callout', ctx.info().demo ? 'デモ用に作成した架空の候補です。' :
      '現在の Skill に対する差分です。候補は独立評価待ちです。この画面から有効化や外部送信は行いません。'),
    result.stopped && h('p', 'muted', '自動処理は停止中です。'),
    result.invalid > 0 && h('p', 'callout danger', result.invalid + ' 件は照合できないため非表示にしました。'),
    result.truncated && h('p', 'muted', '先頭100件を照合しています。'),
    result.items.length ? result.items.map(item => h('button', { class: 'choice', onclick: () => { s.candidate = item.candidate_id; draw(); } },
      icon('layers'), h('div', '', h('b', '', item.skill),
        h('small', '', finding[item.kind] + ' ・ 根拠 ' + item.evidence_count + ' 件 ・ ' + item.candidate_id.slice(0, 8))),
      h('span', 'push'), icon('right'))) : empty('候補はありません', '分析用の作業領域で improve scan が保存した候補を表示します。'));
}

export async function changesPanel(ctx, s, draw) {
  const thread = ctx.thread();
  if (s.reviews) return reviewPanel(ctx, s, draw);
  if (s.allDiffs) {
    const { items, truncated = false, omittedCount = 0 } = await ctx.query('allDiffs');
    const disabled = thread.archived || !!thread.running;
    const totalPending = items.length + omittedCount;
    const totalAdd = items.reduce((n, c) => n + c.added, 0);
    const totalDel = items.reduce((n, c) => n + c.removed, 0);
    return h('div', 'file-page',
      h('div', 'subnav',
        tool('変更一覧に戻る', 'back', () => { s.allDiffs = false; draw(); }),
        h('b', '', 'まとめて差分表示（' + items.length + (truncated ? ' / ' + totalPending : '') + ' 件）'),
        h('span', 'push'),
        h('span', 'positive', '+' + totalAdd),
        h('span', 'negative', '−' + totalDel)),
      h('div', 'combined-diff-scroll',
        truncated && h('div', 'callout', '表示上限に達したため、残り ' + omittedCount + ' 件の差分は省略しています。個別の変更から確認してください。'),
        items.length
          ? items.map(item => {
            const { lines } = diffView(item.parts);
            return h('details', { class: 'combined-section', open: '' },
              h('summary', '', icon(item.created ? 'plus' : 'diff', 14),
                h('b', 'truncate', item.path),
                h('span', 'push'),
                h('span', 'positive mono', '+' + item.added),
                h('span', 'negative mono', '−' + item.removed),
                button('個別表示', null, e => { e.preventDefault(); s.allDiffs = false; s.change = item.id; draw(); }, 'text-btn')),
              lines);
          })
          : empty('確認待ちの変更案はありません', 'ファイルを編集するか、Pi の変更提案を作成するとまとめてレビューできます。')),
      totalPending > 0 && h('div', 'bottom-bar',
        button('すべて却下', 'close', async () => { await ctx.action('rejectAll'); s.allDiffs = false; draw(); }, 'btn', { disabled }),
        h('span', 'push'),
        button('すべて反映 (' + totalPending + ')', 'check', async () => { await ctx.action('approveAll'); s.allDiffs = false; draw(); }, 'btn primary', { disabled })));
  }
  if (s.change || s.gitPath) {
    const diff = s.change ? await ctx.query('diff', { change: s.change }) : await ctx.query('gitDiff', { path: s.gitPath });
    const onReview = !thread.archived ? async ({ line, kind, text }) => {
      const comment = await ask({
        title: 'インラインレビューコメント',
        placeholder: '例: ここ、境界値が0のときのガードも必要では？',
        detail: [h('code', '', diff.path + ':L' + line), h('pre', 'raw', text.slice(0, 400))],
        submit: '引用に追加'
      });
      if (!comment) return;
      const snippet = `${diff.path}:L${line} (${kind === 'add' ? '追加' : '削除'})\n${text.trim().slice(0, 600)}\nレビューコメント: ${comment}`;
      ctx.cite({ messageId: null, label: base(diff.path) + ':L' + line, text: snippet });
    } : null;
    const changeIndices = [];
    for (let idx = 0; idx < diff.parts.length; idx++) {
      const k = diff.parts[idx].kind;
      if (k === 'add' || k === 'remove') changeIndices.push(idx);
    }
    const canPartial = diff.status === 'pending' && changeIndices.length > 1;
    const selectedSet = canPartial ? new Set(changeIndices) : null;
    let partialBtn;
    const syncPartialBtn = () => {
      if (!partialBtn || !selectedSet) return;
      const all = selectedSet.size === changeIndices.length;
      partialBtn.textContent = all ? '反映する' : '選択箇所を反映 (' + selectedSet.size + '/' + changeIndices.length + ')';
      partialBtn.disabled = disabled || selectedSet.size === 0;
    };
    const diffLayout = storageGet('localStorage', 'ade.diffLayout') === 'split' ? 'split' : 'unified';
    const { lines, added, removed, controls } = diffView(diff.parts, onReview,
      canPartial ? { selected: selectedSet, onChange: syncPartialBtn } : null, diffLayout);
    async function decide(op) {
      if (op === 'approve' && selectedSet && selectedSet.size < changeIndices.length) {
        await ctx.action('approveHunks', { change: diff.id, indices: [...selectedSet] });
        draw(true);
        return;
      }
      await ctx.action(op, { change: diff.id });
      notify(({ approve: 'ファイルに反映しました', reject: '変更案を却下しました', undo: '反映前の内容に戻しました' })[op]);
      draw(true);
    }
    const disabled = thread.archived || !!thread.running;
    const gitEntry = s.gitPath ? ctx.state().git?.files?.find(f => f.path === s.gitPath) : null;
    partialBtn = diff.status === 'pending' && button('反映する', 'check', () => decide('approve'), 'btn primary', { disabled });
    return h('div', 'file-page',
      h('div', 'subnav', tool('変更一覧に戻る', 'back', () => { s.change = s.gitPath = null; draw(); }),
        h('b', { title: diff.path }, base(diff.path)), h('span', 'push'), h('span', 'positive', '+' + added),
        h('span', 'negative', '−' + removed),
        button(diffLayout === 'split' ? '並列' : '統合', 'split', () => {
          const ratio = lines.scrollHeight > 0 ? lines.scrollTop / lines.scrollHeight : 0;
          storageSet('localStorage', 'ade.diffLayout', diffLayout === 'split' ? 'unified' : 'split');
          draw(true);
          requestAnimationFrame(() => {
            const nextEl = document.querySelector('#panel .diff-scroll');
            if (nextEl && ratio > 0) nextEl.scrollTop = Math.round(nextEl.scrollHeight * ratio);
          });
        }, 'btn compact', { title: '統合差分 / 並列差分を切り替え', 'aria-label': '差分レイアウトを切替', 'aria-pressed': diffLayout === 'split' }),
        diff.status === 'pending' && syntaxButton(ctx, diff.path, { change: diff.id }, disabled),
        tool('ファイルを開く', 'file', async () => {
          const loaded = await ctx.query('file', { path: diff.path });
          ctx.open('files', { file: loaded, preview: /\.mdx?$/i.test(diff.path), draft: undefined });
        }),
        tool('パスをコピー', 'copy', () => copy(diff.path))),
      h('div', 'file-info', h('span', 'truncate', diff.path), h('span', 'push'), controls,
        s.change ? terms[diff.status] : 'HEAD → 作業ファイル'), lines,
      h('div', 'bottom-bar', button('差分を引用', 'thread', () => { const excerpt = []; for (let i = 0; i < diff.parts.length; i++) { const part = diff.parts[i]; if (part.kind !== 'same') excerpt.push(part.text.replace(/^/gm, part.kind === 'add' ? '+ ' : '- ')); } return ctx.quote(diff.path + '\n' + excerpt.join('\n'),
      'この差分の影響と、追加すべきテストを検討してください。'); }, 'text-btn', { disabled: thread.archived }),
        h('span', 'push'),
        gitEntry && !gitEntry.code.includes('?') && gitEntry.unstaged && button('変更を破棄', 'undo', async () => {
          const yes = await ask({
            title: '作業ファイルの変更を破棄しますか？',
            submit: '破棄して戻す',
            detail: [h('code', '', diff.path), h('p', 'muted', '未コミット・未ステージの変更を元に戻します。この操作は取り消せません。')]
          });
          if (!yes) return;
          await ctx.action('gitDiscard', { path: diff.path, confirm: true });
          s.gitPath = null;
          draw();
        }, 'btn', { disabled }),
        gitEntry && (gitEntry.staged && !gitEntry.unstaged
          ? button('ステージ解除', 'minus', async () => {
            await ctx.action('gitUnstage', { path: diff.path });
            draw(true);
          }, 'btn', { disabled })
          : button('ステージ', 'plus', async () => {
            await ctx.action('gitStage', { path: diff.path });
            draw(true);
          }, 'btn', { disabled })),
        diff.status === 'pending' && [button('却下', 'close', () => decide('reject'), 'btn', { disabled }), partialBtn],
        diff.status === 'applied' && !diff.created && button('反映を戻す', 'restore', () => decide('undo'), 'btn', { disabled })));
  }
  const git = await ctx.query('git');
  const stagedFiles = git ? git.files.filter(f => f.staged) : [];
  const drafts = [];
  let pendingCount = 0;
  for (let i = thread.changes.length - 1; i >= 0; i--) {
    const ch = thread.changes[i];
    drafts.push(ch);
    if (ch.status === 'pending') pendingCount++;
  }
  // Remember the last viewed diff scope filter (t3code #53158).
  const scope = s.scope ?? 'all';
  const showProposals = scope === 'all' || scope === 'proposals';
  const showGit = scope === 'all' || scope === 'git';
  const scopeBar = h('div', 'sidebar-groups',
    [['all', 'すべて'], ['proposals', '提案 (' + drafts.length + ')'], ['git', 'Git (' + (git?.files.length ?? 0) + ')']].map(([k, label]) =>
      h('button', {
        type: 'button',
        class: 'group-pill' + (scope === k ? ' active' : ''),
        onclick: () => { s.scope = k; draw(true); }
      }, label)));
  return h('div', 'pane-content', heading('変更の確認',
    tool('テストを実行', 'play', ctx.tests, 'tool', { disabled: !!thread.running || thread.archived }),
    tool('再読み込み', 'refresh', () => draw())),
    scopeBar,
    h('div', 'actions',
      button('Skill の改善候補', 'layers', () => { s.reviews = true; draw(); }, 'btn compact'),
      pendingCount > 1 && [
        button('まとめて差分', 'diff', () => { s.allDiffs = true; draw(); }, 'btn compact'),
        button('すべて反映 (' + pendingCount + ')', 'check', async () => {
          await ctx.action('approveAll');
          draw();
        }, 'btn compact primary', { disabled: !!thread.running || thread.archived }),
        button('すべて却下', 'close', async () => {
          await ctx.action('rejectAll');
          draw();
        }, 'btn compact', { disabled: !!thread.running || thread.archived })
      ]),
    showProposals && [
      h('div', 'section-heading', 'このスレッドの提案', h('span', 'count', drafts.length)),
      drafts.length ? drafts.map(c => h('button', { class: 'file-item', onclick: () => { s.change = c.id; draw(); } },
        icon(c.created ? 'plus' : 'diff'), h('span', 'truncate', c.path), h('span', 'push'),
        h('span', 'badge ' + c.status, terms[c.status]), icon('right', 13)))
        : h('div', 'callout', '承認した提案だけが反映されます。ファイルを開いて編集すると、ここで差分を確認できます。')
    ],
    showGit && [
      h('div', 'section-heading', icon('branch'), git?.branch || 'Git', h('span', 'push'),
        !ctx.info().offline && !ctx.info().demo && git && tool('PR 状態を確認', 'refresh', async () => {
          s.prStatus = await ctx.query('prStatus');
          draw(true);
        }),
        h('small', 'mono', git?.head?.slice(0, 8))),
    s.prStatus?.pr && h('div', 'pr-status-card',
      h('div', 'meta',
        icon('link', 13),
        h('b', '', '#' + s.prStatus.pr.number),
        h('span', 'truncate', s.prStatus.pr.title),
        h('span', 'push'),
        h('span', 'badge ' + (s.prStatus.pr.checks.state === 'passing' ? 'good' : s.prStatus.pr.checks.state === 'pending' ? 'pending' : ''),
          s.prStatus.pr.queued ? 'Merge queue' : s.prStatus.pr.checks.state === 'passing' ? 'チェック合格'
            : s.prStatus.pr.checks.state === 'failing' ? '失敗 ' + s.prStatus.pr.checks.failed
              : s.prStatus.pr.checks.state === 'pending' ? '待機/期限切れ ' + s.prStatus.pr.checks.pending
                : s.prStatus.pr.state)),
      s.prStatus.pr.url && h('div', 'actions',
        button('URL をコピー', 'copy', () => copy(s.prStatus.pr.url), 'text-btn'))),
    git && h('div', 'actions',
      git.files.length > 0 && button(stagedFiles.length ? 'ステージ済みをコミット (' + stagedFiles.length + ')' : '変更をコミット', 'check', async () => {
        const useStaged = stagedFiles.length > 0;
        const targetFiles = useStaged ? stagedFiles : git.files;
        const msg = await ask({
          title: useStaged ? 'ステージ済みをコミット' : '変更をコミット',
          initial: 'feat: ' + thread.title.slice(0, 56),
          detail: [
            h('p', '', 'ブランチ: ', h('code', '', git.branch), '（対象 ' + targetFiles.length + ' 件）'),
            h('pre', 'raw', (() => {
              let out = '';
              const cap = Math.min(12, targetFiles.length);
              for (let i = 0; i < cap; i++) out += (i ? '\n' : '') + targetFiles[i].code + ' ' + targetFiles[i].path;
              return out;
            })())
          ],
          submit: 'コミットを作成'
        });
        if (msg) {
          await ctx.action('gitCommit', { message: msg, confirm: true, stagedOnly: useStaged });
          draw();
        }
      }, 'btn compact primary', { disabled: !!thread.running || thread.archived }),
      git.files.length > 1 && git.files.some(f => f.unstaged) && button('すべてステージ', 'plus', async () => {
        await ctx.action('gitStageAll');
        draw(true);
      }, 'btn compact', { disabled: !!thread.running || thread.archived }),
      git.files.length > 1 && stagedFiles.length > 0 && button('すべて解除', 'minus', async () => {
        await ctx.action('gitUnstageAll');
        draw(true);
      }, 'btn compact', { disabled: !!thread.running || thread.archived }),
      button('PR 下書きを作成', 'link', async () => {
        const draft = await ctx.query('prDraft');
        const box = h('div', 'dialog-body',
          h('p', 'muted', 'ブランチ: ', h('code', '', draft.branch)),
          h('b', '', draft.title),
          h('pre', 'raw', draft.body),
          h('div', 'actions end',
            button('本文をコピー', 'copy', () => copy(draft.body), 'btn compact'),
            button('gh pr create をコピー', 'terminal', () => copy(draft.command), 'btn compact primary')));
        modal('PR 下書き', box);
      }, 'btn compact')),
    thread.branch && ctx.state().rootPath && button(ctx.state().rootPath, 'copy', () => copy(ctx.state().rootPath), 'choice mono'),
    !git ? h('p', 'muted', 'Git リポジトリのルートを指定すると、コミットとの差分を表示できます。')
      : !git.files.length ? h('p', 'muted', '表示対象の変更はありません。')
        : git.files.map(f => h('div', 'git-file-row',
          h('button', { class: 'file-item', onclick: () => { s.gitPath = f.path; draw(); } },
            h('b', 'mono', f.code),
            h('span', 'truncate', f.path),
            f.staged && h('span', 'badge good', 'staged'),
            h('span', 'push'),
            icon('right', 13)),
          f.staged && !f.unstaged
            ? button('解除', 'minus', async e => {
              e.stopPropagation();
              await ctx.action('gitUnstage', { path: f.path });
              draw(true);
            }, 'text-btn git-stage-btn', { disabled: !!thread.running || thread.archived, title: 'ステージを解除' })
            : button('ステージ', 'plus', async e => {
              e.stopPropagation();
              await ctx.action('gitStage', { path: f.path });
              draw(true);
            }, 'text-btn git-stage-btn', { disabled: !!thread.running || thread.archived, title: 'このファイルをステージ' }))),
    git && h('p', 'muted tiny', 'HEAD と作業ファイルを比較します。保護されたパスは表示しません。' +
      (git.truncated ? '先頭150件を表示しています。' : ''))]);
}

const missing = { vertex_auth: 'Vertex AI の認証', adk_entrypoint: '分析モジュール', adk_python: 'Python 環境', output_parent: '出力フォルダ',
  python3_on_path: 'python3', review_skill: '映像用 Skill', review_parent: '監査素材の保存先' };

export async function analysisPanel(ctx, s, draw) {
  if (s.report) {
    const part = s.part || 'report';
    const back = () => {
      document.getElementById('shell')?.classList.remove('wide-panel');
      s.report = null; s.viewerUrl = null; s.viewerLabel = null; s.gcsPlan = null; s.gcsReceipt = null; draw();
    };
    const isWide = Boolean(document.getElementById('shell')?.classList.contains('wide-panel'));
    const toggleWide = event => {
      const wide = document.getElementById('shell')?.classList.toggle('wide-panel');
      const target = event.currentTarget;
      target.title = wide ? '通常幅に戻す' : 'パネルを広げる';
      target.setAttribute('aria-label', target.title);
      target.replaceChildren(icon(wide ? 'shrink' : 'expand', 17));
    };
    const formatSize = bytes => bytes >= 1024 * 1024
      ? (bytes / (1024 * 1024)).toFixed(1) + ' MB'
      : bytes >= 1024 ? Math.round(bytes / 1024) + ' KB' : bytes + ' B';
    const fileMeta = name => {
      if (/\.html?$/i.test(name)) return { badge: 'HTML', cls: 'kind-html', desc: '試合分析レポート本体（動画は別ファイル）' };
      if (name === 'report_data.json') return { badge: 'DATA', cls: 'kind-data', desc: '構造化分析データ（クリップ監査・戦術示唆）' };
      if (name === 'initial_annotations.json') return { badge: 'ANNO', cls: 'kind-anno', desc: 'スペース注釈・矢印座標データ' };
      if (name === 'vertex_audit.json') return { badge: 'AUDIT', cls: 'kind-audit', desc: 'Vertex AI 監査・コスト見積り記録' };
      if (name === 'evidence.json') return { badge: 'PROOF', cls: 'kind-proof', desc: 'ハッシュ検証・実行エビデンス' };
      return { badge: 'FILE', cls: '', desc: '生成ファイル' };
    };
    let body, sourcePath, artifact = null;
    try {
      const messageId = s.report;
      if (s.artifact?.messageId !== messageId || Date.now() - s.artifact.at > 90 * 60 * 1000) {
        const info = await ctx.query('reportArtifact', { message: messageId });
        if (s.report !== messageId) return;
        s.artifact = { messageId, at: Date.now(), ...info };
        s.viewerUrl = null;
        s.viewerLabel = null;
      }
      artifact = s.artifact;
    } catch { artifact = null; }
    const isHtml = Boolean(artifact?.isHtml);
    const isFrame = part === 'report' && artifact?.interactive && artifact.entryUrl;
    try {
      if (part === 'artifacts' && !artifact) {
        body = h('p', 'callout danger', '成果物を照合できません。「再照合」を押して確認してください。');
      } else if (part === 'artifacts') {
        const gcsStatus = await ctx.query('gcsPublishStatus');
        const gcsForm = (s.gcsForm ||= { bucket: gcsStatus.defaultBucket || '', title: '', allowNewTeam: false, allowNewMatch: false });
        const planInfo = s.gcsPlan && s.gcsPlan.messageId === s.report ? s.gcsPlan : null;
        const receiptInfo = s.gcsReceipt && s.gcsReceipt.messageId === s.report ? s.gcsReceipt : null;
        const entryDownload = artifact?.files?.find(f => f.isEntry);
        const kpiStrip = h('div', 'artifact-kpis',
          h('div', 'artifact-kpi', h('small', '', '検証状態'), h('b', 'kpi-good', '照合済み')),
          h('div', 'artifact-kpi', h('small', '', 'クリップ'), h('b', '', `${artifact?.mediaCounts?.clips ?? 0} 本`)),
          h('div', 'artifact-kpi', h('small', '', 'サムネイル'), h('b', '', `${artifact?.mediaCounts?.thumbs ?? 0} 枚`)),
          h('div', 'artifact-kpi', h('small', '', '3D / Lab'), h('b', artifact?.has3dViewer && artifact?.hasTacticalLab ? 'kpi-good' : '', artifact?.has3dViewer && artifact?.hasTacticalLab ? '生成済み' : '未生成')),
          h('div', 'artifact-kpi', h('small', '', '主要ファイル'), h('b', '', formatSize(artifact?.totalBytes ?? 0))));
        const q = artifact.quality;
        const scope = q && h('section', 'artifact-section',
          h('h3', '', '映像で確認できた範囲'),
          h('p', '', '観察記録 ' + q.reviewed_count + ' / ' + q.clip_count + ' 本　試合中のシュート ' + q.match_shots
            + ' 本　PK戦 ' + q.shootout_kicks + ' 本　判定保留 ' + q.held_candidates + ' 件'),
          h('p', 'muted tiny', '抽出した場面だけの集計です。試合全体の得点やシュート数は確定できません。'));
        const quickCards = h('div', 'artifact-launch-grid',
          entryDownload && h('div', 'artifact-launch-card is-primary',
            h('div', 'launch-head', icon('spark', 15), h('b', '', 'HTML 分析レポート')),
            h('p', 'muted tiny', artifact.bundleUrl
              ? 'ZIP に映像と閲覧用ファイルをまとめます。展開後に index.html を開いてください。'
              : artifact.interactive ? '映像付きでの閲覧はADEで。HTMLのみの保存には動画と3Dは含まれません。'
                : 'ADEでは本文を表示します。元のHTMLも保存できます。'),
            h('div', 'actions',
              button('ADE内で表示', 'file', () => { s.viewerUrl = null; s.viewerLabel = null; s.part = 'report'; draw(); }, 'btn primary compact'),
              artifact.bundleUrl && h('a', { class: 'btn compact', href: artifact.bundleUrl, download: 'review.zip' }, icon('download', 13), '映像付きZIPを保存'),
              artifact.canRerender && button('保存データで新版を作成', 'refresh', async () => {
                const message = s.report;
                const ok = await ask({
                  title: '同じ映像と分析結果で新版を作成しますか？',
                  detail: [h('p', '', '元のレポートは残し、映像を複製してこのスレッドに新版を追加します。Vertex AIへの再送・追加課金はありません。'),
                    ...(artifact.legacyReplay ? [h('p', 'muted', '旧版には監査ファイルと注釈の保存時ハッシュがありません。映像は現在の監査記録と照合します。表示名の記録がない場合は「自チーム」「対戦相手」と表示します。')] : [])],
                  submit: '新版を作成'
                });
                if (ok && message === s.report) await ctx.action('rerenderReport', { message, confirm: true });
              }, 'btn compact', { disabled: ctx.thread().archived || Boolean(ctx.thread().running) }),
              h('a', { class: 'btn compact', href: entryDownload.url, target: '_blank', rel: 'noopener noreferrer' }, '別タブで開く'),
              h('a', { class: 'btn compact', href: entryDownload.downloadUrl, download: entryDownload.name }, icon('download', 13), 'HTMLのみ保存'))),
          artifact?.has3dViewer && h('div', 'artifact-launch-card',
            h('div', 'launch-head', icon('layers', 15), h('b', '', '3D空間ビューア')),
            h('p', 'muted tiny', '回転・拡大可能な 3D ピッチ上に注釈スペース・矢印を表示します。'),
            h('div', 'actions',
              button('ADE内で開く', 'play', () => { s.viewerUrl = artifact.viewer3dUrl; s.viewerLabel = '3D空間ビューア'; s.part = 'report'; draw(); }, 'btn compact'),
              h('a', { class: 'text-btn', href: artifact.viewer3dUrl, target: '_blank', rel: 'noopener noreferrer' }, '別タブ ↗'))),
          artifact?.hasTacticalLab && h('div', 'artifact-launch-card',
            h('div', 'launch-head', icon('target', 15), h('b', '', 'Tactical Lab')),
            h('p', 'muted tiny', '選手ドラッグ・Voronoi支配率・12×8 xT グリッドで配置を試せます。'),
            h('div', 'actions',
              button('ADE内で開く', 'play', () => { s.viewerUrl = artifact.tacticalLabUrl; s.viewerLabel = 'Tactical Lab'; s.part = 'report'; draw(); }, 'btn compact'),
              h('a', { class: 'text-btn', href: artifact.tacticalLabUrl, target: '_blank', rel: 'noopener noreferrer' }, '別タブ ↗'))));
        const thumbStrip = artifact?.sampleThumbs?.length > 0 && h('section', 'artifact-section',
          h('div', 'line-title', h('h3', '', '映像サムネイル（先頭6件）'), h('span', 'push'),
            h('span', 'muted tiny', `全 ${artifact.mediaCounts.thumbs} 枚`)),
          h('div', 'artifact-thumb-grid', artifact.sampleThumbs.map(th =>
            h('a', { class: 'artifact-thumb-item', href: th.url, target: '_blank', rel: 'noopener noreferrer', title: th.name },
              h('img', { src: th.url, alt: th.name, loading: 'lazy' }),
              h('span', 'mono tiny', th.name.replace(/\.(?:jpg|jpeg|png|webp)$/i, ''))))));
        const fileRows = (artifact?.files || []).map(f => {
          const fm = fileMeta(f.name);
          return h('div', 'artifact-row',
            h('span', 'artifact-kind ' + fm.cls, fm.badge),
            h('div', 'artifact-row-main',
              h('span', 'artifact-name', f.name),
              h('small', 'muted', fm.desc)),
            h('span', 'muted tiny mono', formatSize(f.size)),
            f.isEntry && h('a', { class: 'text-btn', href: f.url, target: '_blank', rel: 'noopener noreferrer' }, '開く'),
            h('a', { class: 'btn compact', href: f.downloadUrl, download: f.name }, icon('download', 13), '保存'));
        });
        const gcsCard = h('section', 'gcs-card',
          h('div', 'line-title', h('h3', '', 'GCS（dev）に反映'), h('span', 'push'),
            h('span', 'badge' + (gcsStatus.available ? ' good' : ''), gcsStatus.available ? 'dev 連携可' : '未設定')),
          !gcsStatus.available
            ? h('p', 'muted tiny', gcsStatus.reason || 'GCS 公開スクリプトが見つかりません。')
            : h('div', 'gcs-form',
              h('div', 'gcs-steps',
                h('span', 'gcs-step active', '1. 設定'),
                h('span', 'gcs-step' + (planInfo || receiptInfo ? ' active' : ''), '2. 公開計画'),
                h('span', 'gcs-step' + (receiptInfo ? ' active' : ''), '3. dev 反映')),
              h('p', 'muted tiny', '読取専用の公開計画を確認してから dev バケットへ反映します。prd へは接続しません。'),
              h('div', 'gcs-fields',
                h('label', 'control', 'GCS バケット（任意・未指定時は既定値）',
                  h('input', {
                    type: 'text', value: gcsForm.bucket, placeholder: 'your-dev-bucket', spellcheck: 'false',
                    oninput: e => { gcsForm.bucket = e.target.value; }
                  })),
                h('label', 'control', '表示タイトル（任意）',
                  h('input', {
                    type: 'text', value: gcsForm.title, placeholder: '試合分析レポート',
                    oninput: e => { gcsForm.title = e.target.value; }
                  }))),
              h('div', 'gcs-checks',
                h('label', 'check-inline',
                  h('input', { type: 'checkbox', checked: gcsForm.allowNewTeam, onchange: e => { gcsForm.allowNewTeam = e.target.checked; } }),
                  '新規チーム作成を許可'),
                h('label', 'check-inline',
                  h('input', { type: 'checkbox', checked: gcsForm.allowNewMatch, onchange: e => { gcsForm.allowNewMatch = e.target.checked; } }),
                  '新規試合追加を許可')),
              h('div', 'actions',
                button('公開計画を作成（読取専用）', 'shield', async () => {
                  const res = await ctx.query('gcsPublishPlan', {
                    message: s.report,
                    bucket: gcsForm.bucket,
                    title: gcsForm.title,
                    allowNewTeam: gcsForm.allowNewTeam,
                    allowNewMatch: gcsForm.allowNewMatch
                  });
                  s.gcsPlan = { messageId: s.report, ...res };
                  s.gcsReceipt = null;
                  notify('GCS（dev）公開計画を作成しました');
                  draw();
                }, 'btn compact')),
              planInfo && h('div', 'gcs-plan',
                h('div', 'meta', icon('shield', 13), h('b', '', '公開計画 '), h('code', '', planInfo.planDigest)),
                h('p', 'tiny', `環境: ${planInfo.env} ／ バケット: ${planInfo.bucket || '既定'} ／ 版: ${planInfo.version || '自動'} ／ ${planInfo.fileCount} ファイル（${formatSize(planInfo.totalBytes)}）`),
                (planInfo.requiresNewTeam || planInfo.requiresNewMatch) && h('p', 'tiny muted',
                  [planInfo.requiresNewTeam && '新規チーム追加', planInfo.requiresNewMatch && '新規試合追加'].filter(Boolean).join('・')),
                button('dev GCS に反映', 'play', async () => {
                  const ok = await ask({
                    title: 'GCS（dev）へ反映しますか？',
                    detail: [
                      h('p', '', `バケット: ${planInfo.bucket || '既定'} ／ 版: ${planInfo.version || '自動'} ／ ${planInfo.fileCount} ファイル（${formatSize(planInfo.totalBytes)}）`),
                      h('code', '', planInfo.planDigest)],
                    submit: 'dev に反映する'
                  });
                  if (!ok) return;
                  const res = await ctx.query('gcsPublishApply', { planId: planInfo.planId, confirm: true });
                  s.gcsReceipt = { messageId: s.report, ...res };
                  s.gcsPlan = null;
                  notify('GCS（dev）へ反映しました');
                  draw();
                }, 'btn primary compact')),
              receiptInfo && h('div', 'callout', `GCS（dev）反映完了: ${receiptInfo.bucket || '既定'} ／ ${receiptInfo.version || ''}（${receiptInfo.uploadedCount} ファイル・${receiptInfo.receiptDigest}）`)));
        body = h('div', 'artifacts-view',
          kpiStrip,
          scope,
          quickCards,
          thumbStrip,
          h('section', 'artifact-section',
            h('div', 'line-title', h('h3', '', '出力ファイル一覧'), h('span', 'push'),
              h('span', 'muted tiny', `${fileRows.length} ファイル`)),
            fileRows.length ? h('div', 'artifact-list', fileRows) : empty('成果物ファイルが見つかりません', '再照合を試してください。')),
          gcsCard);
      } else if (isFrame) {
        const activeSrc = s.viewerUrl || artifact.entryUrl;
        body = h('iframe', {
          class: 'report-frame',
          src: activeSrc,
          title: s.viewerLabel || 'HTML レポートプレビュー',
          sandbox: 'allow-scripts allow-same-origin allow-downloads'
        });
      } else {
        const previewPart = part === 'source' ? 'report' : part;
        const { text, path } = await ctx.query('report', { message: s.report, part: previewPart });
        sourcePath = path;
        if (part === 'report') body = readingView(text);
        else if (part === 'source') body = h('pre', 'raw', text);
        else {
          let value = text;
          try { value = JSON.stringify(JSON.parse(text), null, 2); } catch { /* plain evidence */ }
          body = h('pre', 'raw', value);
        }
      }
    } catch (error) { body = h('p', 'callout danger', error.display ?? '成果物を開けません。'); }
    const entryDownload = artifact?.files?.find(f => f.isEntry);
    return h('div', 'file-page', h('div', 'subnav', tool('分析に戻る', 'back', back),
      button('レポート', 'file', () => { s.viewerUrl = null; s.viewerLabel = null; s.part = 'report'; draw(); }, 'text-btn', { 'aria-pressed': part === 'report' && !s.viewerUrl }),
      artifact?.has3dViewer && button('3D', 'layers', () => { s.viewerUrl = artifact.viewer3dUrl; s.viewerLabel = '3D空間ビューア'; s.part = 'report'; draw(); }, 'text-btn', { 'aria-pressed': part === 'report' && s.viewerUrl === artifact.viewer3dUrl }),
      artifact?.hasTacticalLab && button('Lab', 'target', () => { s.viewerUrl = artifact.tacticalLabUrl; s.viewerLabel = 'Tactical Lab'; s.part = 'report'; draw(); }, 'text-btn', { 'aria-pressed': part === 'report' && s.viewerUrl === artifact.tacticalLabUrl }),
      isHtml && button('ソース', 'code', () => { s.part = 'source'; draw(); }, 'text-btn', { 'aria-pressed': part === 'source' }),
      button('根拠', 'shield', () => { s.part = 'evidence'; draw(); }, 'text-btn', { 'aria-pressed': part === 'evidence' }),
      button('成果物・GCS', 'download', () => { s.part = 'artifacts'; draw(); }, 'text-btn', { 'aria-pressed': part === 'artifacts' }),
      h('span', 'push'),
      tool(isWide ? '通常幅に戻す' : 'パネルを広げる', isWide ? 'shrink' : 'expand', toggleWide),
      entryDownload && h('a', { class: 'tool', href: s.viewerUrl || entryDownload.url, target: '_blank', rel: 'noopener noreferrer', title: '別タブで開く', 'aria-label': '別タブで開く' }, icon('right')),
      entryDownload && h('a', { class: 'tool', href: entryDownload.downloadUrl, download: entryDownload.name, title: 'HTML をダウンロード', 'aria-label': 'HTML をダウンロード' }, icon('download')),
      sourcePath && tool('照合したファイルのパスをコピー', 'copy', () => copy(sourcePath)),
      tool('再照合', 'refresh', () => { s.artifact = null; draw(); })),
    isFrame ? h('div', 'report-frame-wrap', body) : h('div', 'doc-scroll', body),
    !isFrame && part !== 'artifacts' && body.tagName !== 'P' && h('div', 'bottom-bar',
      button('内容を引用', 'thread', () => ctx.quote(body.innerText, 'この記録から確認できる事実と、検証が必要な点を分けてください。'),
        'btn compact', { disabled: ctx.thread().archived }),
      h('small', 'muted', '先頭3,200文字まで。送信前に確認できます。')));
  }
  const diagnosis = await ctx.query('doctor');
  const form = s.plan;
  const vertexOnly = (ctx.info().videoSkills || []).filter(s => !s.custom && ['player', 'coach'].includes(s.mode));
  const choices = [...diagnosis.skills, ...vertexOnly.map(s => ({ skill_id: s.id, input: 'vertex-video',
    missing: ctx.info().vertex?.available ? [] : ['vertex_auth'] }))];
  const choice = choices.find(item => item.skill_id === form.skill);
  const inputs = [];
  const control = (field, label, placeholder, optional = false, multi = false) => {
    const el = h(multi ? 'textarea' : 'input', { placeholder, spellcheck: 'false', required: optional ? null : '',
      'aria-label': label, oninput: e => {
        form[field] = e.target.value;
        if (field === 'video') {
          form.allowVertexMedia = false;
          const consent = e.target.form?.querySelector('[name="vertex-consent"]');
          if (consent) consent.checked = false;
        }
      } });
    el.value = form[field] ?? '';
    inputs.push(h('label', 'control', label, el));
  };
  if (choice) {
    control('team', 'チーム ID', 'team-a');
    if (choice.input === 'manifest') {
      control('game', '試合 ID', 'match-1');
      control('input', '台帳のパス', 'inputs/game.json');
    } else {
      const multiple = form.skill === 'opponent-scouting-gameplan';
      const isVertex = choice.input === 'vertex-video' || form.runner === 'vertex';
      const engineSelect = h('select', {
        'aria-label': '実行エンジン',
        onchange: e => { form.runner = e.target.value; draw(true); }
      },
      h('option', { value: 'default', selected: !isVertex }, '既定（Antigravity / 既存バンドル）'),
      h('option', { value: 'vertex', selected: isVertex }, 'Vertex AI（動画から直接生成）'));
      if (choice.input !== 'vertex-video') inputs.push(h('label', 'control', '実行エンジン', engineSelect));
      control('video', multiple ? '映像 URL または MP4（1行に1件、最大3件）' : '映像 URL または MP4', 'Veo / YouTube URL、または下の枠で MP4 をアップロード', false, multiple);
      if (ctx.uploadVideo && !ctx.info().offline) {
        const statusEl = h('small', { class: 'muted upload-status', role: 'status' },
          form.video ? '' : 'または .mp4 / .mov / .webm をここにドラッグ＆ドロップ（最大 2 GiB）');
        const prog = h('progress', { class: 'upload-progress', max: 100, value: 0, hidden: true });
        const fileInput = h('input', {
          type: 'file', accept: '.mp4,.mov,.webm,.m4v,video/mp4,video/quicktime,video/webm',
          'aria-label': '動画ファイルをアップロード',
          onchange: async e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) await runUpload(file);
          }
        });
        async function runUpload(file) {
          const selected = () => (form.video || '').split('\n').map(row => row.trim()).filter(Boolean);
          if (multiple && selected().length >= 3) {
            statusEl.textContent = '映像は3件までです。差し替える行を先に削除してください。';
            return;
          }
          const skill = form.skill;
          prog.hidden = false;
          prog.value = 0;
          statusEl.textContent = file.name + ' をアップロード中…';
          try {
            const res = await ctx.uploadVideo(file, pct => {
              prog.value = pct;
              statusEl.textContent = file.name + ' をアップロード中… ' + pct + '%';
            });
            prog.value = 100;
            if (form !== s.plan || form.skill !== skill || (multiple && selected().length >= 3)) {
              notify('入力が変わったため、アップロードした映像は選択に追加していません。', true);
              return;
            }
            form.allowVertexMedia = false;
            form.video = multiple ? [...selected(), res.path].join('\n') : res.path;
            const sizeMiB = (res.bytes / (1024 * 1024)).toLocaleString('ja-JP', { maximumFractionDigits: 1 });
            statusEl.textContent = 'アップロード済み: ' + res.name + '（' + sizeMiB + ' MiB）';
            notify('動画ファイルをアップロードしました: ' + res.name);
            draw(true);
          } catch (error) {
            prog.hidden = true;
            statusEl.textContent = error.display || 'アップロードに失敗しました。';
            showError(error);
          }
        }
        const zone = h('div', {
          class: 'upload-zone',
          ondragover: e => { e.preventDefault(); zone.classList.add('drag'); },
          ondragleave: () => zone.classList.remove('drag'),
          ondrop: async e => {
            e.preventDefault();
            zone.classList.remove('drag');
            const file = e.dataTransfer?.files?.[0];
            if (file) await runUpload(file);
          }
        }, h('label', 'btn compact', icon('plus', 14), 'MP4 / 動画ファイルを選択', fileInput), statusEl, prog);
        inputs.push(zone);
      }
      if (isVertex) {
        const modelSel = h('select', {
          'aria-label': 'Vertex AI モデル',
          onchange: e => { form.model = e.target.value; }
        }, ['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'].map(m =>
          h('option', { value: m, selected: (form.model || 'gemini-4-neon') === m }, m)));
        const thinkSel = h('select', {
          'aria-label': '推論レベル',
          onchange: e => { form.thinkingLevel = e.target.value; }
        }, ['low', 'medium', 'high'].map(lv =>
          h('option', { value: lv, selected: (form.thinkingLevel || 'low') === lv }, lv)));
        inputs.push(h('label', 'control', 'Vertex AI モデル', modelSel));
        inputs.push(h('label', 'control', '推論レベル', thinkSel));
        control('teamName', 'レポートのチーム名（任意）', '例　青FC', true);
        control('ownKit', '自チームの特徴・ユニフォーム（任意）', '例　白のシャツ、前半は左から右へ攻撃', true);
        if (form.skill === 'player-individual-analysis') {
          control('player', '選手 ID', 'player-10');
          control('playerName', '選手の表示名（任意）', '例　青10番', true);
          control('playerKit', '本人を識別できる特徴（任意）', '例　背番号10、白いスパイク', true);
        }
        if (form.skill === 'own-team-match-review' || form.skill === 'opponent-scouting-gameplan') {
          control('opponentName', '対戦相手の表示名（任意）', '例　赤FC', true);
          control('opponentKit', '相手の特徴・ユニフォーム（任意）', '例　緑のシャツ、黒のパンツ', true);
        }
        const limit = h('input', {
          type: 'number', min: 4, max: 40, step: 1, 'aria-label': 'クリップ数の上限',
          oninput: e => { form.maxClips = e.target.value ? Number(e.target.value) : undefined; }
        });
        limit.value = form.maxClips ?? 12;
        inputs.push(h('label', 'control', 'クリップ数の上限（4〜40本）', limit,
          h('small', 'muted', '本数を増やすと処理時間と分析費が増えます。暗転や映像の長さによっては上限を下回ります。')));
        const vertexInfo = ctx.info().vertex;
        const projLabel = vertexInfo?.project ? vertexInfo.project + ' / ' + vertexInfo.location : 'Google Cloud';
        const consent = h('input', {
          type: 'checkbox', name: 'vertex-consent',
          checked: Boolean(form.allowVertexMedia),
          onchange: e => { form.allowVertexMedia = e.target.checked; }
        });
        inputs.push(h('label', 'control check-row', consent,
          'この映像を Vertex AI（' + projLabel + '）へ送信してレポートを生成することを許可する'));
      } else {
        control('bundle', '監査素材の場所（任意）', '自動照合', true);
      }
    }
    if (form.skill.includes('opponent')) control('opponent', '対戦相手 ID', 'team-b');
    if (form.skill === 'soccer-player') control('player', '選手 ID', 'player-10');
  }
  const runs = ctx.thread().messages.filter(m => m.report).reverse();
  const starters = (ctx.info().pipelines ?? []).filter(p => p.targetTab !== 'studio' || ctx.info().studio.enabled);
  function runPipeline(p) {
    if (p.targetTab === 'reviews') return ctx.open('changes', { reviews: true });
    if (p.prompt === '/doctor' || p.prompt === '/git') {
      ctx.sendLocal(p.prompt);
      if (p.targetTab === 'terminal') ctx.open('terminal');
      return;
    }
    if (p.prompt) ctx.fill(p.prompt);
    ctx.open(p.targetTab);
  }
  let readySkills = 0;
  for (const item of choices) if (!item.missing.length) readySkills++;
  return h('div', 'pane-content', heading('試合分析', tool('環境を再確認', 'refresh', () => draw())),
    h('div', 'crumb', icon('folder'), ctx.info().playground, h('span', 'push'), h('span', 'badge', readySkills + ' / ' + choices.length + ' 準備済み')),
    starters.length > 0 && [
      h('div', 'section-heading', icon('workflow', 14), 'スターターパイプライン'),
      ...starters.map(p => h('div', 'pipeline-card',
        h('div', 'line-title', h('b', '', p.name), h('span', 'push'),
          button('開始', 'play', () => runPipeline(p), 'btn compact', { disabled: ctx.thread().archived || !!ctx.thread().running })),
        h('small', 'muted', p.summary),
        h('div', 'pipeline-steps', p.steps.map((st, idx) => [
          h('span', 'pipeline-step', (idx + 1) + '. ' + st),
          idx < p.steps.length - 1 && icon('right', 11)
        ]))))
    ],
    s.studioPlan && h('div', 'callout', 'dev のチーム・試合 ID を入力しました。この試合の Veo / YouTube リンクを貼り付けるか、下の枠から MP4 動画をアップロードしてください。'),
    ctx.info().offline && h('div', 'callout', 'オフラインでは環境と計画を確認できます。分析エンジンは起動しません。'),
    choices.map(r => {
      const active = r === choice;
      return h('div', 'skill' + (active ? ' expanded' : ''), h('button', { class: 'skill-toggle', 'aria-expanded': active,
        onclick: () => { form.skill = active ? '' : r.skill_id; form.allowVertexMedia = false; draw(true); } },
      icon(r.input === 'manifest' ? 'file' : 'play'), h('div', '', h('b', '', ctx.info().skills[r.skill_id]),
        h('small', '', r.input === 'manifest' ? '試合台帳' : r.input === 'vertex-video' ? 'Vertex AI 映像' : '監査済み映像 / Vertex AI')),
      h('span', 'push'), h('span', 'badge' + (r.missing.length ? '' : ' good'), r.missing.length ? '要設定' : '準備済み'), icon(active ? 'down' : 'right')),
      active && h('form', { class: 'plan-form', onsubmit: async e => {
        e.preventDefault();
        let videos;
        if (form.video) {
          videos = [];
          const rows = form.video.split('\n');
          for (let i = 0; i < rows.length; i++) {
            const v = rows[i].trim();
            if (v) videos.push(v);
          }
        }
        const spec = { ...form, videos, runner: r.input === 'vertex-video' || form.runner === 'vertex' ? 'vertex' : undefined };
        await ctx.action('plan', { spec });
        ctx.chat();
      } },
      r.missing.length > 0 && h('div', 'callout', (() => {
        let out = '不足している項目　';
        for (let i = 0; i < r.missing.length; i++) out += (i ? '、' : '') + (missing[r.missing[i]] || r.missing[i]);
        return out;
      })()),
      inputs, h('button', { type: 'submit', class: 'btn primary', disabled: !!ctx.thread().running || ctx.thread().archived },
        icon('shield'), '実行計画を確認')));
    }),
    runs.length > 0 && h('div', 'section-heading', '成果物'),
    runs.map(m => button(m.report.directory.split('/').at(-1), 'file',
      () => { s.report = m.id; s.part = 'report'; draw(); }, 'file-item')));
}
