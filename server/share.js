import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// Sharing from the phone: an iOS Shortcut in the share sheet posts a link (an Instagram post, a TikTok, a page…) with a
// note. Shed fetches the post's media and caption itself, then starts a session with them attached.

// Sites whose posts Shed downloads. Anything else is passed to the agent as a link only, so a shared URL can never make
// the PC fetch something on its own network.
const MEDIA_HOSTS = /(^|\.)(instagram\.com|tiktok\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|threads\.net|threads\.com|facebook\.com|fb\.watch|reddit\.com|vimeo\.com|pinterest\.com|pin\.it|linkedin\.com)$/i;
const MAX_BYTES = 100 * 1024 * 1024;
const MEDIA_EXT = /\.(mp4|mov|webm|m4v|mkv|jpg|jpeg|png|webp|gif|heic|mp3|m4a)$/i;

export function extractUrl(text) {
  const match = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return '';
  try { const url = new URL(match[0].replace(/[),.;!?]+$/, '')); return ['http:', 'https:'].includes(url.protocol) ? url.toString() : ''; } catch { return ''; }
}
export const siteName = url => { try { const host = new URL(url).hostname.replace(/^www\./, ''); return { 'instagram.com':'Instagram', 'tiktok.com':'TikTok', 'youtube.com':'YouTube', 'youtu.be':'YouTube', 'x.com':'X', 'twitter.com':'X', 'threads.net':'Threads', 'threads.com':'Threads', 'reddit.com':'Reddit' }[host.split('.').slice(-2).join('.')] || host; } catch { return 'web'; } };
export const fetchesMedia = url => { try { return MEDIA_HOSTS.test(new URL(url).hostname); } catch { return false; } };

function run(cmd, args, timeoutMs) {
  return new Promise(resolve => {
    let stderr = '', done = false;
    const child = spawn(cmd, args, { stdio:['ignore', 'ignore', 'pipe'], windowsHide:true });
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(-1, 'Timed out.'); }, timeoutMs);
    const finish = (code, extra = '') => { if (done) return; done = true; clearTimeout(timer); resolve({ code, stderr:(stderr + extra).slice(-2000) }); };
    child.stderr.on('data', chunk => { stderr += chunk; if (stderr.length > 20000) stderr = stderr.slice(-4000); });
    child.on('error', error => finish(-1, error.message));
    child.on('close', code => finish(code));
  });
}

// yt-dlp handles videos and most carousels; `cookiesBrowser` lets it use the person's own login for posts behind one.
async function viaYtDlp(url, dir, cookiesBrowser) {
  const args = ['--no-progress', '--no-warnings', '--playlist-items', '1-10', '--max-filesize', '100M', '--socket-timeout', '20',
    '--write-info-json', '--no-write-playlist-metafiles', '-P', dir, '-o', '%(id)s-%(autonumber)s.%(ext)s',
    ...(cookiesBrowser ? ['--cookies-from-browser', cookiesBrowser] : []), '--', url];
  const result = await run('yt-dlp', args, 150000);
  let caption = '', author = '', date = '';
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.info.json'))) {
    try { const info = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); caption ||= info.description || info.title || ''; author ||= info.uploader || info.channel || ''; date ||= info.upload_date || ''; } catch {}
    fs.rmSync(path.join(dir, name), { force:true });
  }
  return { caption, author, date:date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'), error:result.code === 0 ? '' : (result.stderr.match(/ERROR: (.*)/)?.[1] || result.stderr.trim().split('\n').pop() || 'yt-dlp failed.') };
}

const decode = s => s.replace(/&quot;/g, '"').replace(/&#039;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

// What the site shows link previews: the post's image or video and its caption.
async function viaPreview(url, dir) {
  const response = await fetch(url, { headers:{ 'User-Agent':'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)' }, signal:AbortSignal.timeout(20000), redirect:'follow' });
  const html = (await response.text()).slice(0, 2_000_000);
  const meta = name => { const m = html.match(new RegExp(`<meta[^>]+(?:property|name)="${name}"[^>]+content="([^"]*)"`, 'i')); return m ? decode(m[1]) : ''; };
  const caption = meta('og:description') || meta('description') || meta('og:title');
  const media = meta('og:video') || meta('og:video:secure_url') || meta('og:image');
  if (media && /^https:\/\//.test(media)) {
    const file = response.ok ? await fetch(media, { signal:AbortSignal.timeout(60000) }) : null;
    if (file?.ok && Number(file.headers.get('content-length') || 0) <= MAX_BYTES) {
      const type = file.headers.get('content-type') || '';
      const ext = type.includes('mp4') ? '.mp4' : type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : type.includes('video') ? '.mp4' : '.jpg';
      const bytes = Buffer.from(await file.arrayBuffer());
      if (bytes.length && bytes.length <= MAX_BYTES) fs.writeFileSync(path.join(dir, `post${ext}`), bytes, { mode:0o600 });
    }
  }
  return { caption };
}

// Downloads what it can into a temporary folder. Returns the files found and the post's caption; never throws.
export async function fetchShared(url, { cookiesBrowser = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-share-'));
  const result = { dir, files:[], caption:'', author:'', date:'', note:'' };
  if (!fetchesMedia(url)) return result;
  try {
    Object.assign(result, await viaYtDlp(url, dir, cookiesBrowser));
  } catch (error) { result.error = error.message; }
  const media = () => fs.readdirSync(dir).filter(n => MEDIA_EXT.test(n)).map(n => path.join(dir, n));
  if (!media().length) {
    try { const preview = await viaPreview(url, dir); result.caption ||= preview.caption; } catch {}
  }
  result.files = media();
  if (!result.files.length) result.note = `Shed could not download this post${result.error ? ` (${result.error.slice(0, 200)})` : ''}. yt-dlp is installed on this PC if you want to try yourself${cookiesBrowser ? '' : '; the post may need a login'}.`;
  return result;
}

export function sharePrompt({ url, text, note, fetched }) {
  const site = siteName(url);
  const ask = String(note || '').trim() || `Take a look at this ${site} post and tell me what's in it.`;
  const extra = url && String(text || '').replace(url, '').trim();
  return [
    ask,
    '',
    url ? `Shared from my phone (${site}): ${url}` : `Shared from my phone:\n${String(text || '').trim()}`,
    extra && extra.length < 2000 ? `Shared text: ${extra}` : '',
    fetched?.author ? `Posted by: ${fetched.author}${fetched.date ? ` on ${fetched.date}` : ''}` : '',
    fetched?.caption ? `Post caption:\n"""\n${fetched.caption.slice(0, 4000)}\n"""` : '',
    fetched?.note || '',
  ].filter(Boolean).join('\n');
}
