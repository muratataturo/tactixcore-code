import { h, button, tool, ask, notify } from './render.mjs';
import { openAnnotator } from './annotate.mjs';

export function releaseVideo(state) {
  const film = state.video;
  if (!film) return;
  film.player.pause();
  film.player.removeAttribute('src');
  film.player.load();
  URL.revokeObjectURL(film.url);
  delete state.video;
}

const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

export function videoControls(ctx, state, shot, draw) {
  const film = state.video;
  const t = ctx.thread();
  if (!film) {
    const input = h('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime', hidden: true,
      'aria-label': '手元の試合映像', onchange: () => {
        const file = input.files[0];
        if (!file || ctx.thread().id !== t.id) return;
        if (!/\.(mp4|mov|webm)$/i.test(file.name)) return notify('MP4、WebM、MOV を選んでください。', true);
        releaseVideo(state);
        const url = URL.createObjectURL(file);
        const player = h('video', { controls: '', playsinline: '', preload: 'metadata',
          disableremoteplayback: '', 'aria-label': '手元の映像', src: url });
        player.onerror = () => { if (state.video?.player === player) notify('この形式をブラウザで再生できません。', true); };
        state.video = { player, url, marks: new Map() };
        draw(true);
      } });
    return h('div', 'link-video', input, button('映像と照合', 'video', () => input.click(), 'text-btn'),
      h('small', '', 'このブラウザでのみ再生'));
  }
  const { player, marks } = film;
  const time = shot && (marks.get(shot.id) ?? shot.videoSeconds);
  function jump() {
    if (!shot) return;
    const point = time ?? Math.max(0, shot.minute - 1) * 60;
    if (player.readyState < 1 || !Number.isFinite(player.duration)) return notify('映像を読み込んでいます。', true);
    if (point > player.duration) return notify('映像の長さを超えています。再生位置を合わせて時刻を記録できます。', true);
    player.pause();
    player.currentTime = point;
  }
  if (shot && film.selected !== shot.id) {
    film.selected = shot.id;
    const seek = () => {
      if (film.selected === shot.id && (time ?? Math.max(0, shot.minute - 1) * 60) <= player.duration) jump();
    };
    if (player.readyState) seek();
    else player.addEventListener('loadedmetadata', seek, { once: true });
  }
  async function record() {
    if (!shot || player.readyState < 1 || player.currentTime > 86400) return notify('再生位置を確認してください。', true);
    player.pause();
    marks.set(shot.id, Math.round(player.currentTime * 1000) / 1000);
    draw(true);
  }
  async function propose() {
    const path = await ask({ title: '時刻付きのシュート記録を作成', initial: 'shots-' + t.id.slice(0, 8) + '.json',
      detail: '全選手のシュートと映像内の時刻を新しい JSON にまとめます。動画本体とファイル名は含みません。', submit: '差分を確認' });
    if (!path || ctx.thread().id !== t.id) return;
    if (!/\.json$/i.test(path)) return notify('拡張子は .json にしてください。', true);
    const shots = t.match.shots.map(({ id, ...event }) => marks.has(id) ? { ...event, videoSeconds: marks.get(id) } : event);
    const text = JSON.stringify({ schema: 'tactixcore-shots/v1', ...t.match, shots }, null, 2) + '\n';
    await ctx.action('draft', { path, text, sha: null });
    ctx.open('changes', { change: ctx.thread().changes.at(-1).id });
  }
  async function close() {
    if (marks.size && !await ask({ title: '映像を閉じますか？', detail: 'この画面で記録した未保存の時刻を破棄します。作成済みの変更案は残ります。',
      submit: '閉じる' })) return;
    releaseVideo(state);
    draw(true);
  }
  return h('section', 'video-box',
    h('div', 'line-title', h('b', '', '映像と照合'), h('span', 'push'), h('small', '', '動画の送信なし'), tool('映像を閉じる', 'close', close)),
    player, h('div', 'actions',
      shot && button(time === undefined ? shot.minute + '分付近へ' : clock(time) + ' へ', 'clock', jump, 'text-btn'),
      shot && button('時刻を記録', 'pin', record, 'text-btn', { disabled: t.archived }),
      button('フレームに注釈', 'draw', () => openAnnotator(ctx, {
        source: player,
        title: '映像フレームに注釈を描く',
        caption: (shot ? shot.minute + '分 ' + shot.player + ' ／ ' : '') + '映像 ' + clock(player.currentTime || 0)
      }), 'text-btn', { disabled: t.archived }),
      marks.size > 0 && button('JSON を作成', 'file', propose, 'btn compact', { disabled: t.archived || !!t.running })),
    h('small', '', '時刻未設定の場面は試合開始からの目安です。記録した時刻は JSON の変更案にして保存できます。'));
}
