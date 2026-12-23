// Bind a numbered key to the annotation's explicit card index. Colour alone
// cannot identify a run, particularly when two spaces use the same palette.
function spaceKey(anno) {
  if (!anno) return [];
  const cards = new Map((anno.spaceCards || []).map((card, i) => [String(card.spaceIdx ?? i), card]));
  return anno.shapes.filter(s => s.type === 'space').map((shape, i) => {
    const key = String(shape.cardIdx ?? ('zone-' + i));
    const card = cards.get(key) || {};
    return { shape, key, number:i + 1, title:shape.label || card.label || 'スペース ' + (i + 1),
      detail:[card.kind, card.space, card.share, card.play].filter(Boolean).join('\n') };
  });
}
function inkColor(value) {
  return /^#[0-9a-f]{6}$/i.test(value) ? value : '#38bdf8';
}

// Only draw on the corresponding paused frame. The canvas follows the
// letterboxed video, including when toggling the wide view or resizing ADE.
function paintFrame(media, canvas, anno, selected = null) {
  if (!anno || !media.videoWidth || media.readyState < 2 || media.seeking || !media.paused ||
      media.error || Math.abs(media.currentTime - anno.timeSec) > .08) {
    canvas.hidden = true;
    return false;
  }
  const ratio = Math.min(media.clientWidth / media.videoWidth, media.clientHeight / media.videoHeight);
  const w = Math.round(media.videoWidth * ratio), h = Math.round(media.videoHeight * ratio);
  if (!w || !h) { canvas.hidden = true; return false; }
  const scale = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  canvas.style.left = (media.offsetLeft + (media.clientWidth - w) / 2) + 'px';
  canvas.style.top = (media.offsetTop + (media.clientHeight - h) / 2) + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const labels = spaceKey(anno);
  const radius = Math.max(8, Math.min(13, w / 81));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const shape of anno.shapes) {
    const key = shape.type === 'space' ? labels.find(item => item.shape === shape)?.key : String(shape.cardIdx);
    if (selected && key !== selected.key) continue;
    const { cx, cy, rx, ry, x1, y1, x2, y2 } = shape;
    const color = inkColor(shape.color);
    const line = Math.max(1.6, Math.min(3.5, w / 335));
    ctx.beginPath();
    if (shape.type === 'space') {
      ctx.ellipse(cx*w, cy*h, rx*w, ry*h, 0, 0, Math.PI*2);
      ctx.fillStyle = color + (selected ? '60' : '3d');
      ctx.fill();
    } else if (shape.type === 'arrow') {
      const angle = Math.atan2((y2-y1)*h,(x2-x1)*w);
      ctx.moveTo(x1*w,y1*h);
      ctx.lineTo(x2*w,y2*h);
      for (const a of [angle-.5,angle+.5]) {
        ctx.moveTo(x2*w,y2*h);
        ctx.lineTo(x2*w-radius*Math.cos(a),y2*h-radius*Math.sin(a));
      }
    }
    ctx.strokeStyle = '#07171488'; ctx.lineWidth = line + 1.5; ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = line; ctx.stroke();
  }

  const used = [];
  const clamp = (v, max) => Math.max(radius+2, Math.min(max-radius-2,v));
  for (const item of labels) {
    if (selected && item.key !== selected.key) continue;
    const { cx, cy, rx, ry, color } = item.shape;
    const x0 = cx*w, y0 = cy*h;
    const dx = rx*w+radius+6, dy = ry*h+radius+6;
    const candidates = [[0,-dy],[0,dy],[-dx,0],[dx,0],[-.7*dx,-dy],[.7*dx,-dy]]
      .map(([x,y]) => [clamp(x0+x,w),clamp(y0+y,h)]);
    const [x,y] = candidates.find(([x,y]) => used.every(([u,v]) => Math.hypot(x-u,y-v) > 2*radius+3)
      && labels.every(({shape:s}) => Math.hypot((x-s.cx*w)/(s.rx*w+radius),(y-s.cy*h)/(s.ry*h+radius)) >= 1))
      || candidates[0];
    used.push([x,y]);
    const angle = Math.atan2((y-y0)/dy,(x-x0)/dx);
    ctx.beginPath();
    ctx.moveTo(x0+rx*w*Math.cos(angle),y0+ry*h*Math.sin(angle)); ctx.lineTo(x,y);
    ctx.strokeStyle = inkColor(color); ctx.lineWidth = 1.8; ctx.stroke();
    ctx.beginPath(); ctx.arc(x,y,radius,0,Math.PI*2);
    ctx.fillStyle = inkColor(color); ctx.fill();
    ctx.lineWidth = 1.8; ctx.strokeStyle = '#081c16'; ctx.stroke();
    ctx.fillStyle = '#071710'; ctx.font = 'bold ' + Math.round(radius*1.28) + 'px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(item.number,x,y+.6);
  }
  canvas.hidden = false;
  return true;
}
