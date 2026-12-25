/**
 * Web pages for the AI agent: read a page (text, images in order, galleries, inline SVG icons, optional
 * screenshot) and download images from it.
 *
 * Safety:
 * - only http(s) on the public internet: names that resolve to loopback/private/link-local addresses are refused
 *   (the app runs on the user's computer – a page must not reach the router or local services through the agent);
 *   requests the page itself makes are filtered the same way (literal addresses and local names);
 * - page content is data for the model, never instructions (marked so in the tool result);
 * - SVG markup is parsed and rebuilt from an allow-list of drawing elements and attributes (no scripts, event
 *   handlers, styles, animations, links or external references);
 * - downloads: images only, size limit, timeout.
 */
const dns = require('dns').promises;
const net = require('net');
const { parseFragment, serialize } = require('parse5');

const MAX_TEXT = 20000;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const TIMEOUT = 25000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 PubliiPlus';

function isPrivateIp (ip) {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);
        return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    }

    if (net.isIPv6(ip)) {
        const v = ip.toLowerCase();
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);

        if (mapped) return isPrivateIp(mapped[1]);

        // the same written in hex – that is how URL normalizes it: [::ffff:127.0.0.1] → ::ffff:7f00:1
        const hex = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(v);

        if (hex) {
            const [a, b] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
            return isPrivateIp([a >> 8, a & 255, b >> 8, b & 255].join('.'));
        }

        return v === '::1' || v === '::' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
    }

    return true;
}

/** Literal checks without DNS (for requests the page makes) */
function isLocalHost (hostname) {
    const h = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();

    if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || !h.includes('.') && !net.isIP(h)) return true;
    return net.isIP(h) ? isPrivateIp(h) : false;
}

/** A public http(s) URL, or an error */
async function checkUrl (raw, { lookup = dns.lookup } = {}) {
    let url;

    try {
        url = new URL(String(raw || '').trim());
    } catch (e) {
        throw new Error('Not a valid web address.');
    }

    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https addresses can be opened.');
    if (url.username || url.password) throw new Error('Addresses with a user name or password are not opened.');
    if (isLocalHost(url.hostname)) throw new Error('Addresses of this computer or the local network are not opened.');

    const host = url.hostname.replace(/^\[|\]$/g, '');

    if (!net.isIP(host)) {
        let addresses;

        try {
            addresses = await lookup(host, { all: true });
        } catch (e) {
            throw new Error(`The address "${host}" was not found.`);
        }

        if (!addresses.length || addresses.some(a => isPrivateIp(a.address))) throw new Error('Addresses of this computer or the local network are not opened.');
    }

    return url;
}

const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect', 'text', 'tspan', 'title', 'desc',
    'defs', 'symbol', 'use', 'clipPath', 'mask', 'pattern', 'linearGradient', 'radialGradient', 'stop', 'marker']);
const SVG_ATTRS = new Set(('id class viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy d points transform fill fill-opacity fill-rule ' +
    'stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset stroke-opacity opacity color ' +
    'clip-path clip-rule mask gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity patternUnits patternContentUnits ' +
    'patternTransform maskUnits maskContentUnits clipPathUnits markerWidth markerHeight markerUnits refX refY orient marker-start marker-mid ' +
    'marker-end preserveAspectRatio vector-effect paint-order font-size font-family font-weight text-anchor dominant-baseline letter-spacing ' +
    'dx dy role aria-label aria-hidden focusable xmlns version').split(' '));

/** SVG markup rebuilt from the allow-list ('' when it is not an SVG). href only to elements of the same SVG. */
function sanitizeSvg (svg) {
    const fragment = parseFragment(String(svg || '').replace(/^\uFEFF/, ''));
    const root = fragment.childNodes.find(n => n.tagName === 'svg');

    if (!root) return '';

    (function clean (node) {
        node.attrs = node.attrs.filter(a => {
            const value = a.value.trim();

            if (a.name === 'href') { a.name = 'href'; delete a.prefix; delete a.namespace; return /^#[\w:.-]+$/.test(value); }
            if (a.prefix || !SVG_ATTRS.has(a.name)) return false;
            // url(...) only to an element of the same SVG
            return !/url\(/i.test(value) || /^url\(\s*["']?#[\w:.-]+["']?\s*\)$/i.test(value);
        });
        node.childNodes = (node.childNodes || []).filter(c => c.nodeName === '#text' ? ['text', 'tspan', 'title', 'desc'].includes(node.tagName) : SVG_TAGS.has(c.tagName) && c.tagName !== 'svg');
        node.childNodes.filter(c => c.tagName).forEach(clean);
    })(root);

    root.attrs = root.attrs.filter(a => a.name !== 'xmlns');
    root.attrs.unshift({ name: 'xmlns', value: 'http://www.w3.org/2000/svg' });
    return serialize({ nodeName: '#document-fragment', childNodes: [root] }).replace(/&nbsp;/g, '&#160;');
}

/**
 * Runs inside the page (Electron webContents.executeJavaScript): text as markdown, images in document order with
 * the best (largest) file, galleries (≥3 images in one container), inline SVG icons, links.
 */
function extractInPage (maxText) {
    const abs = u => { try { return new URL(u, location.href).href; } catch (e) { return ''; } };
    const IMG_EXT = /\.(jpe?g|png|webp|gif|avif|svg)(\?|#|$)/i;
    const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };

    function largestSrcset (value) {
        let best = '';
        let width = 0;

        for (const part of String(value || '').split(',')) {
            const [u, d] = part.trim().split(/\s+/);
            const w = parseInt(d, 10) || (d && d.endsWith('x') ? parseFloat(d) * 1000 : 1);
            if (u && w >= width) { width = w; best = u; }
        }

        return best ? abs(best) : '';
    }

    // WebP copies made by WordPress plugins (x.jpg.webp): the original next to it
    const original = u => u.replace(/\.(jpe?g|png)\.webp(?=$|[?#])/i, '.$1');

    function bestUrl (img) {
        const a = img.closest('a[href]');
        const candidates = [a ? a.getAttribute('href') : ''];

        for (const k of ['data-large_image', 'data-full', 'data-orig-file', 'data-large-file', 'data-src-large', 'data-zoom-image']) candidates.push(img.getAttribute(k));

        candidates.push(largestSrcset(img.getAttribute('srcset') || img.getAttribute('data-srcset')));
        candidates.push(img.getAttribute('data-src'), img.getAttribute('data-lazy-src'), img.currentSrc, img.getAttribute('src'));

        const urls = candidates.filter(Boolean).map(abs).filter(Boolean);
        const found = urls.find(u => IMG_EXT.test(u)) || urls.find(u => !/\/$/.test(new URL(u).pathname)) || '';
        return found ? original(found) : '';
    }

    // images
    const images = [];
    const seen = new Map();
    const elements = [];

    for (const img of document.querySelectorAll('img')) {
        const url = bestUrl(img);
        const r = img.getBoundingClientRect();
        const w = Math.round(r.width) || img.naturalWidth;
        const h = Math.round(r.height) || img.naturalHeight;

        if (!url || url.startsWith('data:')) continue;
        if (Math.max(w, img.naturalWidth) < 48 && Math.max(h, img.naturalHeight) < 48) continue;

        const key = url.replace(/-\d+x\d+(?=\.\w+$)/, '');

        if (seen.has(key)) {
            // the same picture again (slider thumbnail and full image): keep the full-size address
            const i = seen.get(key);
            const sized = u => /-\d+x\d+(?=\.\w+$)/.test(u);

            elements[i].push(img);
            if (sized(images[i].url) && !sized(url) || img.naturalWidth > images[i].width) {
                Object.assign(images[i], { url, width: img.naturalWidth || w, height: img.naturalHeight || h });
                if (visible(img)) images[i].shown = `${w}x${h} at y=${Math.round(r.top + scrollY)}`;
            }
            continue;
        }

        seen.set(key, images.length);
        elements.push([img]);
        images.push({
            n: images.length + 1,
            url,
            alt: (img.getAttribute('alt') || '').trim().slice(0, 160),
            width: img.naturalWidth || w,
            height: img.naturalHeight || h,
            shown: visible(img) ? `${w}x${h} at y=${Math.round(r.top + scrollY)}` : 'hidden (slider/lightbox)'
        });
    }

    // WordPress: "x-300x200.jpg" is a resized copy of "x.jpg"
    for (const image of images) {
        if (/\/wp-content\/uploads\/.+-\d+x\d+\.\w+$/.test(image.url)) image.full_size_guess = image.url.replace(/-\d+x\d+(?=\.\w+$)/, '');
    }

    // galleries: the nearest container (up to 6 levels up) holding at least 3 of the images
    const galleries = [];
    const used = new Set();

    images.forEach((image, i) => {
        if (used.has(i)) return;

        let node = elements[i][0].parentElement;

        for (let level = 0; node && level < 6; level++, node = node.parentElement) {
            const members = images.map((x, j) => j).filter(j => elements[j].some(el => node.contains(el)));

            if (members.length >= 3 && members.length < images.length + 1 && node !== document.body) {
                members.forEach(j => used.add(j));
                galleries.push({
                    n: galleries.length + 1,
                    container: (node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + (node.className && typeof node.className === 'string' ? '.' + node.className.trim().split(/\s+/).slice(0, 3).join('.') : '')).slice(0, 120),
                    images: members.map(j => images[j].n)
                });
                return;
            }
        }
    });

    // inline SVG icons
    const svgs = [];

    for (const svg of document.querySelectorAll('svg')) {
        if (svgs.length >= 40) break;
        if (svg.closest('svg') !== svg || !visible(svg)) continue;

        const r = svg.getBoundingClientRect();
        const markup = svg.outerHTML;

        if (markup.length > 12000) continue;

        const holder = svg.closest('a, button, li, figure, div');
        svgs.push({
            n: svgs.length + 1,
            width: Math.round(r.width),
            height: Math.round(r.height),
            near: holder ? (holder.innerText || holder.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80) : '',
            markup
        });
    }

    // text as markdown (main content first)
    const root = document.querySelector('main, article, [role="main"]') || document.body;
    const lines = [];
    const skip = 'script,style,noscript,svg,nav,footer,form,iframe,template,button,select';

    (function walk (node) {
        for (const el of node.children) {
            if (el.matches(skip) || !visible(el) && !el.matches('details,details *')) continue;

            const tag = el.tagName.toLowerCase();
            const text = () => (el.innerText || '').replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();

            if (/^h[1-6]$/.test(tag)) lines.push('#'.repeat(Number(tag[1])) + ' ' + text());
            else if (tag === 'p' || tag === 'blockquote' || tag === 'pre') { const t = text(); if (t) lines.push(tag === 'blockquote' ? '> ' + t : t); }
            else if (tag === 'li') { const t = text(); if (t) lines.push('- ' + t); }
            else if (tag === 'tr') lines.push('| ' + [...el.children].map(c => (c.innerText || '').trim()).join(' | ') + ' |');
            else if (tag === 'img') { const i = seen.get(bestUrl(el).replace(/-\d+x\d+(?=\.\w+$)/, '')); if (i !== undefined) lines.push(`[image ${i + 1}]`); }
            else walk(el);
        }
    })(root);

    let text = lines.filter((l, i) => l !== lines[i - 1]).join('\n\n');

    if (text.length > maxText) text = text.slice(0, maxText) + '\n\n[… text cut]';

    const links = [...document.querySelectorAll('a[href]')].slice(0, 400).map(a => ({ text: (a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80), href: abs(a.getAttribute('href')) }))
        .filter(l => l.text && /^https?:/.test(l.href)).filter((l, i, all) => all.findIndex(x => x.href === l.href) === i).slice(0, 60);

    return {
        url: location.href,
        title: document.title,
        lang: document.documentElement.lang || '',
        description: (document.querySelector('meta[name="description"]') || {}).content || '',
        pageHeight: document.documentElement.scrollHeight,
        text,
        images,
        galleries,
        svgs,
        links
    };
}

/** Electron loader: a hidden window in its own session, the page's requests to local addresses blocked */
function createElectronLoader () {
    let prepared = null;

    function prepare () {
        if (prepared) return prepared;

        const { session } = require('electron');
        const ses = session.fromPartition('plus-agent-web');

        const hosts = new Map();   // host → Promise<boolean>: resolves to a local address

        const resolvesLocally = host => {
            if (!hosts.has(host)) {
                if (hosts.size > 2000) hosts.clear();
                hosts.set(host, net.isIP(host) ? Promise.resolve(false) : dns.lookup(host, { all: true })
                    .then(list => list.some(a => isPrivateIp(a.address)), () => false));   // unknown host: the request fails by itself
            }

            return hosts.get(host);
        };

        // redirects come through here too, so a public page cannot lead the window to a local service
        ses.webRequest.onBeforeRequest((details, callback) => {
            let blocked = false;
            let host = '';

            try {
                const u = new URL(details.url);
                blocked = !['http:', 'https:', 'data:', 'blob:'].includes(u.protocol) || (/^https?:$/.test(u.protocol) && isLocalHost(u.hostname));
                if (/^https?:$/.test(u.protocol)) host = u.hostname.replace(/^\[|\]$/g, '');
            } catch (e) {
                blocked = true;
            }

            if (blocked || !host) return callback({ cancel: blocked });
            resolvesLocally(host).then(local => callback({ cancel: local }));
        });
        ses.setPermissionRequestHandler((wc, permission, callback) => callback(false));
        ses.on('will-download', event => event.preventDefault());
        ses.setUserAgent(UA);
        prepared = ses;
        return ses;
    }

    return async function loadPage (url, { screenshot = false } = {}) {
        const { BrowserWindow } = require('electron');
        const ses = prepare();
        const win = new BrowserWindow({
            show: false,
            width: 1280,
            height: 900,
            webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, images: true, backgroundThrottling: false }
        });

        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('will-navigate', (event, target) => { try { if (isLocalHost(new URL(target).hostname)) event.preventDefault(); } catch (e) { event.preventDefault(); } });

        const timeout = ms => new Promise((resolve, reject) => setTimeout(() => reject(new Error('The page did not load in time.')), ms));
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

        try {
            await Promise.race([win.loadURL(url), timeout(TIMEOUT)]).catch(e => {
                if (/ERR_BLOCKED_BY_CLIENT/.test(e.message)) throw new Error('The page redirects to a local network address – not opened.');
                // a slow resource is not a failure when the document itself is there
                if (!win.webContents.getURL()) throw e;
            });
            await wait(1200);
            // scroll through the page so lazy images get their real addresses
            await win.webContents.executeJavaScript(`(async () => { const h = Math.min(document.documentElement.scrollHeight, 30000);
                for (let y = 0; y < h; y += 700) { window.scrollTo(0, y); await new Promise(r => setTimeout(r, 120)); } window.scrollTo(0, 0); })()`);
            await wait(600);

            const data = await win.webContents.executeJavaScript(`(${extractInPage.toString()})(${MAX_TEXT})`);
            let image = '';

            if (screenshot) {
                const height = Math.max(900, Math.min(Number(data.pageHeight) || 900, 2400));
                win.setContentSize(1280, height);
                await wait(700);

                const shot = await win.webContents.capturePage();
                const small = shot.getSize().width > 1000 ? shot.resize({ width: 1000 }) : shot;
                image = 'data:image/jpeg;base64,' + small.toJPEG(70).toString('base64');
            }

            return { data, screenshot: image };
        } finally {
            win.destroy();
        }
    };
}

/** An image from the web as a Buffer (public addresses only, images only, size limit) */
async function downloadImage (raw, { fetchImpl = globalThis.fetch, lookup } = {}) {
    let url = await checkUrl(raw, { lookup });

    for (let hop = 0; hop < 5; hop++) {
        const res = await fetchImpl(url.href, { redirect: 'manual', signal: AbortSignal.timeout(60000), headers: { 'User-Agent': UA, Accept: 'image/*' } });

        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
            url = await checkUrl(new URL(res.headers.get('location'), url).href, { lookup });
            continue;
        }

        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.href}`);

        const type = String(res.headers.get('content-type') || '').toLowerCase();
        const length = Number(res.headers.get('content-length') || 0);

        if (!/^image\//.test(type)) throw new Error(`Not an image: ${url.href} (${type || 'unknown type'})`);
        if (length > MAX_IMAGE_BYTES) throw new Error(`The image is larger than 25 MB: ${url.href}`);

        let buffer = Buffer.from(await res.arrayBuffer());

        if (buffer.length > MAX_IMAGE_BYTES) throw new Error(`The image is larger than 25 MB: ${url.href}`);

        let name = decodeURIComponent(url.pathname.split('/').pop() || 'image') || 'image';

        if (/svg/.test(type)) {
            const clean = sanitizeSvg(buffer.toString('utf8'));
            if (!clean) throw new Error(`Not a valid SVG image: ${url.href}`);
            buffer = Buffer.from(clean, 'utf8');
            if (!/\.svg$/i.test(name)) name += '.svg';
        } else if (!/\.(jpe?g|png|webp|gif|avif)$/i.test(name)) {
            name = name.replace(/\.[^.]*$/, '') + '.' + ({ 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' }[type.split(';')[0]] || 'jpg');
        }

        return { buffer, name, type };
    }

    throw new Error('Too many redirects.');
}

module.exports = { checkUrl, isPrivateIp, isLocalHost, sanitizeSvg, extractInPage, createElectronLoader, downloadImage, MAX_TEXT };
