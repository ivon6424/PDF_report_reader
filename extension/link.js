// 纯函数：把网页地址拼成阅读器能识别的外部投递链接。
// 阅读器一侧的对应解析见 electron/main.cjs 的 EXTERNAL_SCHEME / parseLaunchTarget。
// 用 base64url 是为了让中文网址和 & ? 等字符不经过 cmd 脚本的参数拆分。
export const DEFAULT_SCHEME = 'shiyue';

export function b64url(text) {
  const bytes = new TextEncoder().encode(String(text));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeB64url(packed) {
  const swapped = String(packed).replace(/-/g, '+').replace(/_/g, '/');
  const rest = swapped.length % 4;
  const padded = rest ? swapped + '='.repeat(4 - rest) : swapped;
  const binary = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(binary, ch => ch.charCodeAt(0)));
}

export function buildLink(url, scheme = DEFAULT_SCHEME) {
  const raw = String(url || '').trim();
  if (!/^https?:\/\//i.test(raw)) throw new Error('只支持 http 与 https 网页。');
  if (raw.length > 2048) throw new Error('网址过长，请确认是文章地址。');
  return `${scheme}://open?u=${b64url(raw)}`;
}
