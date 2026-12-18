export class AdeError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function ensure(ok, code = 'INVALID_REQUEST', message = '入力内容を確認してください。', status) {
  if (!ok) throw new AdeError(code, message, status);
}

export function line(value, limit = 120) {
  ensure(typeof value === 'string' && value.trim() && !/[\u0000-\u001f\u007f]/.test(value) && value.length <= limit);
  return value.trim();
}

export function messageFor(error) {
  return error instanceof AdeError ? error.message : '処理を完了できませんでした。設定と入力を確認してください。';
}
