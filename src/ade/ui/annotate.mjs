import { h, button, tool, modal, notify } from './render.mjs';

const colors = [
  ['#ffce5d', '黄', 'swatch-yellow'],
  ['#ff5c5c', '赤', 'swatch-red'],
  ['#56e0b8', '緑', 'swatch-green'],
  ['#ffffff', '白', 'swatch-white']
];

function drawArrow(ctx, x1, y1, x2, y2, color) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const head = 14;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawLabel(ctx, x, y, text, color) {
  ctx.save();
  ctx.font = 'bold 16px -apple-system, BlinkMacSystemFont, sans-serif';
  const metrics = ctx.measureText(text);
  const padX = 8, padY = 5, hBox = 24;
  ctx.fillStyle = 'rgba(18, 22, 24, 0.82)';
  ctx.beginPath();
  ctx.roundRect(x - padX, y - hBox + padY, metrics.width + padX * 2, hBox + 4, 6);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

async function svgToBitmap(svgEl, background = '#17493e') {
  const clone = svgEl.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const vb = svgEl.viewBox?.baseVal;
  const w = vb?.width || 708;
  const hgt = vb?.height || 460;
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(hgt));
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('x', String(vb?.x || 0));
  bg.setAttribute('y', String(vb?.y || 0));
  bg.setAttribute('width', String(w));
  bg.setAttribute('height', String(hgt));
  const safeBg = /^#[0-9a-fA-F]{3,8}$/.test(background) ? background : '#17493e';
  bg.setAttribute('fill', safeBg);
  clone.prepend(bg);
  const xml = new XMLSerializer().serializeToString(clone);
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = url;
  });
  return { img, width: Math.min(760, Math.round(w)), height: Math.min(500, Math.round(hgt)) };
}

export async function openAnnotator(ctx, { source, title, caption = '', background }) {
  let width = 720, height = 420;
  let drawBase;
  if (source instanceof HTMLVideoElement) {
    if (source.readyState < 2 || !source.videoWidth) {
      return notify('映像フレームが読み込まれてから注釈を開いてください。', true);
    }
    source.pause();
    const scale = Math.min(1, 760 / source.videoWidth);
    width = Math.max(320, Math.round(source.videoWidth * scale));
    height = Math.max(180, Math.round(source.videoHeight * scale));
    drawBase = c => c.drawImage(source, 0, 0, width, height);
  } else if (source instanceof SVGElement) {
    const bmp = await svgToBitmap(source, background);
    width = bmp.width;
    height = bmp.height;
    drawBase = c => c.drawImage(bmp.img, 0, 0, width, height);
  } else {
    return notify('注釈対象を取得できませんでした。', true);
  }

  const canvas = h('canvas', { class: 'annotate-canvas', width, height });
  const c2d = canvas.getContext('2d');
  let toolMode = 'arrow';
  let color = colors[0][0];
  const shapes = [];
  let drag = null, activePointer;

  const noteInput = h('input', {
    type: 'text',
    value: caption,
    placeholder: 'メモや観点（例: 64分 右SBの絞りが遅れた局面）',
    'aria-label': '注釈メモ'
  });
  const labelInput = h('input', {
    type: 'text',
    placeholder: 'キャンバスに置くテキスト（テキストモード時）',
    'aria-label': '配置するテキスト'
  });

  function renderCanvas() {
    c2d.clearRect(0, 0, width, height);
    drawBase(c2d);
    for (const s of shapes) {
      if (s.type === 'arrow') drawArrow(c2d, s.x1, s.y1, s.x2, s.y2, s.color);
      else if (s.type === 'text') drawLabel(c2d, s.x, s.y, s.text, s.color);
    }
    if (drag) drawArrow(c2d, drag.x1, drag.y1, drag.x2, drag.y2, color);
  }

  function point(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - r.left) * (width / r.width)),
      y: Math.round((e.clientY - r.top) * (height / r.height))
    };
  }

  canvas.addEventListener('pointerdown', e => {
    if (drag || !e.isPrimary || e.button !== 0) return;
    const p = point(e);
    if (toolMode === 'arrow') {
      canvas.setPointerCapture(e.pointerId);
      activePointer = e.pointerId;
      drag = { x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      renderCanvas();
    } else {
      const text = labelInput.value.trim();
      if (!text) return notify('先に配置するテキストを入力してください。', true);
      shapes.push({ type: 'text', x: p.x, y: p.y, text: text.slice(0, 48), color });
      renderCanvas();
    }
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== activePointer) return;
    const p = point(e);
    drag.x2 = p.x;
    drag.y2 = p.y;
    renderCanvas();
  });
  canvas.addEventListener('pointerup', e => {
    if (!drag || e.pointerId !== activePointer) return;
    if (Math.hypot(drag.x2 - drag.x1, drag.y2 - drag.y1) > 8) {
      shapes.push({ type: 'arrow', ...drag, color });
    }
    drag = null;
    renderCanvas();
  });
  for (const event of ['pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(event, e => {
      if (!drag || e.pointerId !== activePointer) return;
      drag = null;
      renderCanvas();
    });
  }

  const arrowBtn = button('矢印', 'link', () => { toolMode = 'arrow'; syncToolbar(); }, 'btn compact');
  const textBtn = button('テキスト', 'edit', () => { toolMode = 'text'; syncToolbar(); labelInput.focus(); }, 'btn compact');
  const swatchRow = h('div', 'annotate-colors');

  function syncToolbar() {
    arrowBtn.classList.toggle('primary', toolMode === 'arrow');
    textBtn.classList.toggle('primary', toolMode === 'text');
    labelInput.hidden = toolMode !== 'text';
    swatchRow.replaceChildren(...colors.map(([hex, name, cls]) => h('button', {
      type: 'button',
      class: 'color-dot ' + cls + (color === hex ? ' active' : ''),
      title: name,
      'aria-label': '色: ' + name,
      onclick: () => { color = hex; syncToolbar(); }
    })));
  }

  const box = h('div', 'dialog-body annotate-body',
    h('div', 'annotate-bar',
      arrowBtn, textBtn, swatchRow, h('span', 'push'),
      tool('1つ戻す', 'undo', () => { shapes.pop(); renderCanvas(); }),
      tool('すべて消去', 'trash', () => { shapes.length = 0; renderCanvas(); })
    ),
    labelInput,
    h('div', 'annotate-stage', canvas),
    noteInput,
    h('small', 'muted', '注釈画像はローカルメモとして端末内のみに保存され、Pi には送信されません。'),
    h('div', 'actions end',
      button('キャンセル', null, () => close()),
      button('引用して質問', 'quote', () => {
        const labels = [];
        let arrowCount = 0;
        for (let i = 0; i < shapes.length; i++) {
          const s = shapes[i];
          if (s.type === 'text') labels.push(s.text);
          else if (s.type === 'arrow') arrowCount++;
        }
        const summary = [
          noteInput.value.trim() || title,
          labels.length ? '注釈ラベル: ' + labels.join(' / ') : '',
          arrowCount ? '矢印マーク: ' + arrowCount + '箇所' : ''
        ].filter(Boolean).join('\n');
        close();
        ctx.quote(summary, 'この注釈メモの局面について、確認観点と改善仮説を整理してください。');
      }, 'btn'),
      button('メモに保存', 'note', async () => {
        const dataUrl = canvas.toDataURL('image/png');
        const labels = [];
        for (let i = 0; i < shapes.length; i++) if (shapes[i].type === 'text') labels.push(shapes[i].text);
        const baseText = noteInput.value.trim() || title;
        const labelLine = labels.length ? '注釈ラベル: ' + labels.join(' / ') : '';
        const summary = baseText && labelLine ? baseText + '\n' + labelLine : (baseText || labelLine);
        await ctx.action('note', { text: summary, annotation: dataUrl });
        close();
        ctx.chat();
      }, 'btn primary')
    )
  );

  const close = modal(title || '場面に注釈を描く', box, 'annotate-modal');
  syncToolbar();
  renderCanvas();
}
