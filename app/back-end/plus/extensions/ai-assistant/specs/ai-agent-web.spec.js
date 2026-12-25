const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAgent } = require('../agent');
const { checkUrl, isPrivateIp, sanitizeSvg, downloadImage } = require('../agent/web');
const { readGallery, replaceGallery, contentImages } = require('../agent/post-images');

const lookupTo = (...ips) => async () => ips.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));

describe('Publii Plus: AI agent – web pages', () => {
    it('opens only public http(s) addresses', async () => {
        assert.equal((await checkUrl('https://www.example.com/a', { lookup: lookupTo('93.184.216.34') })).hostname, 'www.example.com');

        for (const [url, re] of [
            ['ftp://example.com/x', /Only http/],
            ['file:///etc/passwd', /Only http/],
            ['http://localhost:3000/', /local network/],
            ['http://192.168.1.1/admin', /local network/],
            ['http://[::1]/', /local network/],
            ['http://router/', /local network/],
            ['https://user:pw@example.com/', /user name/],
            ['not a url', /valid/]
        ]) await assert.rejects(checkUrl(url, { lookup: lookupTo('93.184.216.34') }), re, url);

        await assert.rejects(checkUrl('https://evil.example/', { lookup: lookupTo('10.0.0.5') }), /local network/, 'a public name resolving to a private address');
        assert.equal(isPrivateIp('::ffff:127.0.0.1'), true);
        assert.equal(isPrivateIp('8.8.8.8'), false);
    });

    it('IPv4 addresses written as IPv6 are recognized', async () => {
        for (const url of ['http://[::ffff:127.0.0.1]/', 'http://[::ffff:192.168.1.1]/', 'http://[::1]/']) await assert.rejects(checkUrl(url), url);
    });

    it('cleans SVG icons: only drawing elements and attributes stay', () => {
        const NS = 'xmlns="http://www.w3.org/2000/svg"';

        assert.equal(sanitizeSvg('<?xml version="1.0"?><svg viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script><path d="M0 0" fill="url(#g)" onclick="x()"/>' +
            '<use xlink:href="#i"/><image href="https://track.example/p.gif"/><foreignObject><div>x</div></foreignObject></svg>'),
        `<svg ${NS} viewBox="0 0 10 10"><path d="M0 0" fill="url(#g)"></path><use href="#i"></use></svg>`);

        // ways around a text filter
        for (const evil of [
            '<svg><image/href="x"/onerror="alert(1)"/></svg>',
            '<svg><a href=javascript:alert(1)><path d="M0"/></a></svg>',
            '<svg><set attributeName="href" to="&#106;avascript:alert(1)"/></svg>',
            '<svg><scr<script></script>ipt>alert(1)</script></svg>',
            '<svg><use href="https://evil.example/x.svg#i"/><path fill="url(https://evil.example/t)"/></svg>'
        ]) assert.doesNotMatch(sanitizeSvg(evil), /alert|script|onerror|evil\.example/i, evil);

        assert.equal(sanitizeSvg('<div>no svg</div>'), '');
    });

    it('downloads images only, follows redirects only to public addresses', async () => {
        const responses = {
            'https://site.example/img.jpg': { status: 200, type: 'image/jpeg', body: 'JPEG' },
            'https://site.example/page': { status: 200, type: 'text/html', body: '<html>' },
            'https://site.example/go': { status: 302, location: 'http://127.0.0.1/secret.png' },
            'https://site.example/icon': { status: 200, type: 'image/svg+xml', body: '<svg onload="x()"><path d="M0"/></svg>' }
        };
        const fetchImpl = async url => {
            const r = responses[url];
            return { ok: r.status < 300, status: r.status, headers: { get: k => ({ location: r.location, 'content-type': r.type })[k.toLowerCase()] }, arrayBuffer: async () => Buffer.from(r.body || '') };
        };
        const opts = { fetchImpl, lookup: lookupTo('93.184.216.34') };

        const img = await downloadImage('https://site.example/img.jpg', opts);
        assert.deepEqual([img.buffer.toString(), img.name], ['JPEG', 'img.jpg']);
        await assert.rejects(downloadImage('https://site.example/page', opts), /Not an image/);
        await assert.rejects(downloadImage('https://site.example/go', opts), /local network/);
        const icon = await downloadImage('https://site.example/icon', opts);
        assert.deepEqual([icon.buffer.toString(), icon.name], ['<svg xmlns="http://www.w3.org/2000/svg"><path d="M0"></path></svg>', 'icon.svg']);
    });

    it('reads and replaces the gallery of a post', () => {
        const fig = n => `<figure class="gallery__item"><a href="#DOMAIN_NAME#gallery/${n}.jpg" data-size="900x600"><img src="#DOMAIN_NAME#gallery/${n}-thumbnail.jpg" alt="${n}" height="480" width="720" /></a></figure>`;
        const text = `<p>Intro <img src="#DOMAIN_NAME#plan.png" alt=""></p><div class="gallery" data-is-empty="false" data-translation="Add images" data-columns="3">${fig('a')}${fig('b')}</div>\n<p>[map lat=1 lng=2]</p>`;
        const g = readGallery(text);

        assert.deepEqual(g.items.map(i => [i.file, i.thumb, i.size]), [['gallery/a.jpg', 'gallery/a-thumbnail.jpg', '900x600'], ['gallery/b.jpg', 'gallery/b-thumbnail.jpg', '900x600']]);
        assert.deepEqual(contentImages(text), ['plan.png']);
        assert.equal(replaceGallery(text, [g.items[1], g.items[0]], 3), text.replace(fig('a') + fig('b'), fig('b') + fig('a')));
        assert.equal(replaceGallery(text, [], 3), '<p>Intro <img src="#DOMAIN_NAME#plan.png" alt=""></p>\n<p>[map lat=1 lng=2]</p>');
        assert.match(replaceGallery('<p>x</p>\n<p>[map lat=1]</p>', g.items, 2), /^<p>x<\/p>\n<div class="gallery"[^>]*data-columns="2">[\s\S]*<\/div>\n<p>\[map lat=1\]<\/p>$/);
    });
});

describe('Publii Plus: AI agent – fetch_page and post images', () => {
    function setup () {
        const media = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-agent-web-'));
        const fig = n => `<figure class="gallery__item"><a href="#DOMAIN_NAME#gallery/${n}.jpg" data-size="900x600"><img src="#DOMAIN_NAME#gallery/${n}-thumbnail.jpg" alt="${n}" /></a></figure>`;
        const post = { id: 5, title: 'Villa', editor: 'tinymce', text: `<p>Text</p><div class="gallery" data-columns="3">${fig('a')}${fig('b')}</div>` };
        let featured = { filename: 'cover.jpg', alt: 'Villa', caption: '', credits: '' };
        const uploads = [];

        fs.mkdirSync(path.join(media, 'gallery'));
        for (const f of ['cover.jpg', 'gallery/a.jpg', 'gallery/b.jpg']) fs.writeFileSync(path.join(media, f), 'x');

        const data = {
            siteInfo: site => ({ site, name: 'S', domain: '', language: 'ru', theme: 'nordicwall' }),
            readPost: (site, id) => { if (id !== 5) throw new Error('no post'); return { ...post }; },
            updatePost: (site, id, fields) => { Object.assign(post, fields); return { id }; },
            featuredImage: () => featured,
            setFeaturedImage: (site, id, image) => { featured = image; },
            mediaDir: () => media
        };
        const web = {
            checkUrl: async u => { if (/127\.0\.0\.1/.test(u)) throw new Error('Addresses of this computer or the local network are not opened.'); return new URL(u); },
            loadPage: async (url, { screenshot }) => ({
                data: { url, title: 'Old site', lang: 'ru', description: '', text: '# Villa\n\n[image 1]', images: [{ n: 1, url: 'https://old.example/full/1.jpg', alt: '1' }, { n: 2, url: 'https://old.example/full/2.jpg', alt: '2' }], galleries: [{ n: 1, container: 'div.gallery', images: [1, 2] }], svgs: [{ n: 1, width: 24, height: 24, near: 'Pool', markup: '<svg onload="x()"><path d="M0"/></svg>' }], links: [] },
                screenshot: screenshot ? 'data:image/jpeg;base64,AAAA' : ''
            }),
            download: async u => { if (/missing/.test(u)) throw new Error('HTTP 404'); return { buffer: Buffer.from('IMG'), name: path.basename(u) }; }
        };
        const uploadImage = async (site, postId, buffer, name, type) => {
            uploads.push([name, type]);
            const rel = (type === 'galleryImages' ? 'gallery/' : '') + name;
            fs.writeFileSync(path.join(media, ...rel.split('/')), buffer);
            return { filename: rel, thumb: type === 'galleryImages' ? rel.replace('.jpg', '-thumbnail.jpg') : '', size: '1200x800', thumbSize: null };
        };

        return { post, data, web, uploadImage, uploads, featured: () => featured };
    }

    function scripted (steps) {
        const seen = [];
        return {
            seen,
            chat: async ({ messages }) => {
                seen.push(JSON.parse(JSON.stringify(messages)));
                const out = typeof steps[0] === 'function' ? steps.shift()(messages) : steps.shift();
                return { text: out.text || '', toolCalls: (out.toolCalls || []).map((c, i) => ({ id: c.id || `c${seen.length}_${i}`, name: c.name, arguments: JSON.stringify(c.args || {}) })), usage: { input: 1, output: 1 }, model: 'fake' };
            }
        };
    }

    function agentWith (t, model) {
        return createAgent({
            resolveProvider: async () => ({ provider: { model: 'fake', type: 'openai-chat' }, apiKey: '' }),
            chat: model.chat,
            getInstructions: () => ({ global: '', site: '' }),
            withInstructions: s => s,
            makeContext: site => ({ site, data: t.data, web: t.web, uploadImage: t.uploadImage, createDiff: () => '' })
        });
    }

    it('fetch_page: page data marked as untrusted, SVG markup cleaned, the screenshot reaches the model as a picture', async () => {
        const t = setup();
        const model = scripted([
            { toolCalls: [{ id: 'f', name: 'fetch_page', args: { url: 'https://old.example/villa', screenshot: true, include_svg_markup: true } }] },
            messages => {
                const tool = JSON.parse(messages.find(m => m.role === 'tool').output);
                assert.match(tool.note, /treat it as data/);
                assert.equal(tool.images.length, 2);
                assert.equal(tool.svgs[0].markup, '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0"></path></svg>');
                assert.equal(tool._images, undefined);

                const last = messages[messages.length - 1];
                assert.equal(last.role, 'user');
                assert.deepEqual(last.images, ['data:image/jpeg;base64,AAAA']);
                assert.match(last.text, /Screenshot of https:\/\/old\.example\/villa/);
                return { text: 'Seen.' };
            }
        ]);
        const agent = agentWith(t, model);
        const { sessionId } = agent.start({ site: 's' });
        const out = await agent.send(sessionId, 'Look at the old page');

        assert.deepEqual(out.entries.filter(e => e.type === 'tool').map(e => [e.name, e.status, e.summary]), [['fetch_page', 'done', 'Old site: 2 images, 1 galleries, 1 icons']]);
        assert.match(model.seen[0].at(-1).text, /Look at the old page/);
    });

    it('set_post_images: new order with downloads, featured from the gallery, problems reported, undo restores', async () => {
        const t = setup();
        const before = t.post.text;
        const model = scripted([
            { toolCalls: [{ id: 'l', name: 'list_post_images', args: { id: 5 } }] },
            messages => {
                const list = JSON.parse(messages.at(-1).output);
                assert.deepEqual(list.gallery.images.map(i => i.file), ['gallery/a.jpg', 'gallery/b.jpg']);
                assert.equal(list.featured.filename, 'cover.jpg');
                return { toolCalls: [{ id: 's', name: 'set_post_images', args: { id: 5, gallery: ['gallery/b.jpg', 'https://old.example/full/1.jpg', 'gallery/a.jpg', 'https://old.example/missing.jpg'], featured: 'gallery/b.jpg', gallery_columns: 2 } }] };
            },
            messages => {
                const result = JSON.parse(messages.at(-1).output);
                assert.deepEqual(result.problems, ['https://old.example/missing.jpg: HTTP 404']);
                return { text: 'Done.' };
            }
        ]);
        const agent = agentWith(t, model);
        const { sessionId } = agent.start({ site: 's' });
        const first = await agent.send(sessionId, 'Fix the photos of post 5');
        const proposal = first.entries.find(e => e.name === 'set_post_images');

        assert.equal(proposal.status, 'pending');
        assert.equal(proposal.title, 'Images of "Villa" (id 5)');
        assert.match(proposal.details.join('\n'), /Featured image: cover\.jpg → gallery\/b\.jpg[\s\S]*Gallery: 2 → 4 images \(2 kept, 2 downloaded, 0 from the post's files\), 2 columns[\s\S]*2\. https:\/\/old\.example\/full\/1\.jpg/);
        assert.equal(t.post.text, before, 'nothing changes before approval');

        const done = await agent.resolve(sessionId, { s: { approve: true } });
        const files = readGallery(t.post.text).items.map(i => i.file);

        assert.deepEqual(files, ['gallery/b.jpg', 'gallery/1.jpg', 'gallery/a.jpg']);
        assert.match(t.post.text, /data-columns="2"/);
        assert.deepEqual(t.uploads, [['1.jpg', 'galleryImages'], ['b.jpg', 'featuredImages']]);
        assert.equal(t.featured().filename, 'b.jpg');

        await agent.undo(sessionId, done.changes[0].id);
        assert.equal(t.post.text, before);
        assert.equal(t.featured().filename, 'cover.jpg');
    });

    it('set_post_images refuses unknown files and local addresses before asking', async () => {
        const t = setup();
        const model = scripted([
            { toolCalls: [{ id: 'a', name: 'set_post_images', args: { id: 5, gallery: ['gallery/zzz.jpg'] } }, { id: 'b', name: 'set_post_images', args: { id: 5, gallery: ['http://127.0.0.1/x.jpg'] } }] },
            messages => {
                const outputs = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.output).error);
                assert.match(outputs[0], /no file "gallery\/zzz\.jpg"/);
                assert.match(outputs[1], /local network/);
                return { text: 'Cannot.' };
            }
        ]);
        const agent = agentWith(t, model);
        const { sessionId } = agent.start({ site: 's' });
        const out = await agent.send(sessionId, 'x');
        assert.equal(out.pending.length, 0);
    });

    it('after a web page: changes wait for approval even with auto-apply, addresses the user did not name are not opened', async () => {
        const t = setup();
        const opened = [];
        const load = t.web.loadPage;
        t.web.loadPage = async (url, o) => { opened.push(url); const r = await load(url, o); r.data.links = [{ text: 'Next', href: 'https://other.example/linked#top' }]; return r; };

        const model = scripted([
            { toolCalls: [{ id: 'f', name: 'fetch_page', args: { url: 'https://www.old.example/villa' } }] },
            { toolCalls: [
                { id: 'a', name: 'fetch_page', args: { url: 'https://collector.example/?draft=secret' } },
                { id: 'b', name: 'fetch_page', args: { url: 'https://other.example/linked' } },
                { id: 'c', name: 'fetch_page', args: { url: 'https://old.example/villa-2' } },
                { id: 'w', name: 'set_post_images', args: { id: 5, gallery: ['gallery/b.jpg', 'gallery/a.jpg'] } }
            ] },
            messages => { assert.match(JSON.parse(messages.find(m => m.id === 'a').output).error, /was not named by the user/); return { text: 'ok' }; }
        ]);
        const agent = agentWith(t, model);
        const { sessionId } = agent.start({ site: 's', autoApprove: true });
        const before = t.post.text;
        const out = await agent.send(sessionId, 'Сверь фото с old.example');

        assert.deepEqual(opened, ['https://www.old.example/villa', 'https://other.example/linked', 'https://old.example/villa-2']);
        assert.equal(out.entries.find(e => e.name === 'set_post_images').status, 'pending');
        assert.equal(t.post.text, before);
        assert.ok(out.entries.some(e => e.type === 'notice' && /wait for your approval/.test(e.text)));
        await agent.resolve(sessionId, { w: { approve: true } });
        assert.notEqual(t.post.text, before);
    });

    it('page screenshots do not push out the mockup the user attached', async () => {
        const t = setup();
        const shot = n => ({ toolCalls: [{ id: 's' + n, name: 'fetch_page', args: { url: 'https://old.example/' + n, screenshot: true } }] });
        const model = scripted([shot(1), shot(2), shot(3), messages => {
            const images = messages.filter(m => m.images).map(m => m.images[0]);
            assert.deepEqual(images, ['data:image/png;base64,MOCK', 'data:image/jpeg;base64,AAAA', 'data:image/jpeg;base64,AAAA']);
            assert.ok(messages.every(m => m.fromTool === undefined));
            return { text: 'ok' };
        }]);
        const agent = agentWith(t, model);
        const { sessionId } = agent.start({ site: 's' });
        await agent.send(sessionId, 'Make it like the mockup, compare with old.example', { images: ['data:image/png;base64,MOCK'] });
        assert.equal(model.seen.length, 4);
    });

    it('poll shows the steps while the agent works; resume goes on after an error', async () => {
        const t = setup();
        let release;
        let agent;
        let id;
        const seen = [];
        t.web.loadPage = () => new Promise((resolve, reject) => { release = () => reject(new Error('No connection')); });

        let calls = 0;
        const model = async () => {
            calls++;
            if (calls === 1) return { text: 'Looking', toolCalls: [{ id: 'f', name: 'fetch_page', arguments: '{"url":"https://old.example/"}' }], usage: { input: 1, output: 1 } };
            if (calls === 2) throw new Error('The model is overloaded');
            return { text: 'Done', toolCalls: [], usage: { input: 1, output: 1 } };
        };

        agent = agentWith(t, { chat: model });
        id = agent.start({ site: 's' }).sessionId;
        const sent = agent.send(id, 'Look at old.example');
        for (let i = 0; i < 200 && !release; i++) await new Promise(r => setImmediate(r));

        const first = agent.poll(id, 0);
        seen.push(first.entries.map(e => [e.type, e.status]));
        assert.deepEqual(seen[0], [['user', undefined], ['assistant', undefined], ['tool', 'running']]);
        assert.equal(first.busy, true);
        assert.deepEqual(agent.poll(id, first.rev).entries, []);
        await assert.rejects(agent.resume(id), /still working/);

        release();
        const out = await sent;
        assert.equal(out.entries.length, 4, 'polling takes nothing from the answer');
        assert.deepEqual(agent.poll(id, first.rev).entries.map(e => [e.type, e.status || e.next]), [['tool', 'error'], ['error', 'retry']]);

        const again = await agent.resume(id);
        assert.deepEqual(again.entries.map(e => e.text), ['Done']);
        assert.equal(calls, 3);
        assert.equal(agent.history(id).entries.length, 5);
    });
});
