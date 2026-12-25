/**
 * Writes converted WordPress items (convert.js) into Publii websites: one post per item and language.
 *
 * - posts are created with Publii's Post model and updated in place on the next run (state: item → post id);
 * - images: featured image, gallery (Publii's gallery block markup with thumbnails), images in the text –
 *   each uploaded through Publii's image pipeline (responsive versions, thumbnails); an image is uploaded once
 *   per post and kept on later runs;
 * - a post changed in Publii after the import is not overwritten (unless forced);
 * - database work runs in withSite() (synchronous, the site's database opened for the call); downloads and image
 *   processing run between those calls.
 */
const crypto = require('crypto');
const path = require('path');
const { composeText, galleryHtml } = require('./convert');

const EDIT_TOLERANCE = 2000;
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

const VIEW_TYPES = { price: 'text', propertyRef: 'text', propertyStatus: 'select' };

function viewSettingsOf (values) {
    const out = {};

    for (const [key, value] of Object.entries(values || {})) out[key] = { type: VIEW_TYPES[key] || 'text', value: String(value) };
    return out;
}

const tagName = (tag, lang, sourceLang) => {
    const names = tag.names || {};
    return names[lang] || (tag.suggested || {})[lang] || names[sourceLang] || Object.values(names)[0] || tag.slug;
};

/** Tag rows with our slug; the name of an existing tag with that slug is kept. → tag names for Publii's Post model */
function ensureTags (db, tags, lang, sourceLang) {
    const names = [];

    for (const tag of tags) {
        const existing = db.prepare('SELECT name FROM tags WHERE slug = @slug').get({ slug: tag.slug });

        if (existing) {
            names.push(existing.name);
            continue;
        }

        const name = tagName(tag, lang, sourceLang);
        const sameName = db.prepare('SELECT name FROM tags WHERE name = @name').get({ name });

        if (!sameName) db.prepare("INSERT INTO tags VALUES(null, @name, @slug, '', '')").run({ name, slug: tag.slug });
        names.push(name);
    }

    return [...new Set(names)];
}

/** Results of fn over list, at most `limit` at a time, in the list's order */
async function pool (list, limit, fn) {
    const out = new Array(list.length);
    let next = 0;

    async function worker () {
        while (next < list.length) {
            const i = next++;
            out[i] = await fn(list[i], i);
        }
    }

    await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
    return out;
}

/**
 * @param {object} o
 * @param {function} o.withSite     (site, db => …) synchronous database access
 * @param {object}   o.data         createPubliiData({ app })
 * @param {function} o.uploadImage  async (site, postId, buffer, name, imageType) → { filename, thumb, size, thumbSize }
 *                                  (paths relative to the post's media folder, e.g. "gallery/x.jpg")
 * @param {function} o.fetchImage   async (url) → Buffer
 * @param {function} o.fileExists   (site, postId, relPath) → boolean
 */
function createWriter ({ withSite, data, uploadImage, fetchImage, fileExists = () => true, now = () => Date.now(), concurrency = 4 }) {
    async function image (site, postId, cache, url, type, alt, errors, uniqueName = n => n) {
        const key = type + ' ' + url;
        const known = cache[key];

        if (known && fileExists(site, postId, known.filename)) return { ...known, alt };

        try {
            const buffer = await fetchImage(url);
            const name = decodeURIComponent(path.posix.basename(new URL(url).pathname)) || 'image.jpg';
            const saved = await uploadImage(site, postId, buffer, uniqueName(name), type);

            cache[key] = saved;
            return { ...saved, alt };
        } catch (e) {
            errors.push(`${url}: ${e.message}`);
            return null;
        }
    }

    /**
     * onCreated(entry) is called as soon as the post exists: saved by the caller, so an interrupted import goes on
     * with this post next time instead of creating it again.
     * @returns {Promise<{ action: 'created'|'updated'|'unchanged'|'edited', entry, errors: string[] }>}
     */
    async function writeItem ({ item, lang, site, sourceLang, entry, force = false, onCreated = () => {} }) {
        const l = item.langs[lang];
        const errors = [];
        // suggested tag names are not content: a better name must not rewrite every post
        const contentHash = hash([l, item.viewSettings, item.flags, item.tags.map(({ suggested, ...tag }) => tag), item.featured, item.gallery, item.created]);
        const current = entry && entry.postId ? withSite(site, () => data.exists(site, entry.postId) ? data.modifiedAt(site, entry.postId) : null) : null;

        if (current !== null && !force && !entry.incomplete) {
            if (current > (entry.modified || 0) + EDIT_TOLERANCE) {
                // edited in Publii while some images had failed: it is kept, but the gap must not go unnoticed
                const wanted = [item.featured && 'featuredImages ' + item.featured.url, ...item.gallery.map(g => 'galleryImages ' + g.url), ...(l.images || []).map(src => 'contentImages ' + src)].filter(Boolean);
                const missing = new Set(wanted.filter(key => !(entry.images || {})[key])).size;

                if (missing) errors.push(`${missing} image(s) are missing, but the post was edited in Publii and is kept. Ask the AI agent to add the missing photos from the old website.`);
                return { action: 'edited', entry, errors };
            }
            if (entry.hash === contentHash) return { action: 'unchanged', entry, errors };
        }

        let postId = current !== null ? entry.postId : null;
        const created = postId === null;

        if (created) {
            postId = withSite(site, () => data.createPost(site, {
                title: l.title,
                text: '',
                editor: 'tinymce',
                slug: item.slug,
                status: 'draft',
                creationDate: item.created
            }).id);
            onCreated({ postId, hash: '', images: {}, modified: 0, incomplete: true });
        }

        // Publii picks a free file name before it copies the file, so equal names must not be uploaded at the same time
        const names = new Set();
        const uniqueName = name => {
            const { name: base, ext } = path.posix.parse(name);
            let candidate = name;

            for (let n = 2; names.has(candidate.toLowerCase()); n++) candidate = `${base}-${n}${ext}`;
            names.add(candidate.toLowerCase());
            return candidate;
        };

        const cache = created ? {} : { ...((entry && entry.images) || {}) };
        // WordPress alt texts are in the main language: other languages get the post title
        const altOf = alt => (lang === sourceLang && alt) ? alt : l.title;
        const featured = item.featured ? await image(site, postId, cache, item.featured.url, 'featuredImages', altOf(item.featured.alt), errors) : null;
        const uploaded = await pool(item.gallery, concurrency, g => image(site, postId, cache, g.url, 'galleryImages', altOf(g.alt), errors, uniqueName));
        const gallery = uploaded.filter(Boolean).map(img => ({
            full: '#DOMAIN_NAME#' + img.filename,
            thumb: '#DOMAIN_NAME#' + (img.thumb || img.filename),
            size: img.size,
            thumbSize: img.thumbSize,
            alt: img.alt
        }));

        let html = composeText(l, galleryHtml(gallery));

        for (const src of [...new Set(l.images || [])]) {
            const img = await image(site, postId, cache, src, 'contentImages', '', errors);
            if (img) html = html.split(src).join('#DOMAIN_NAME#' + img.filename);
        }

        const { modified, slug } = withSite(site, db => {
            const tags = ensureTags(db, item.tags, lang, sourceLang);

            data.updatePost(site, postId, {
                title: l.title,
                text: html,
                status: 'published',
                flags: item.flags,
                tags,
                metaTitle: l.metaTitle,
                metaDescription: l.metaDescription,
                creationDate: item.created,
                viewSettings: viewSettingsOf(item.viewSettings)
            });

            if (featured) data.setFeaturedImage(site, postId, { filename: featured.filename, alt: featured.alt, caption: '', credits: '' });

            const row = db.prepare('SELECT slug FROM posts WHERE id = @id').get({ id: postId });
            return { modified: data.modifiedAt(site, postId), slug: (row && row.slug) || item.slug };
        });

        return {
            action: created ? 'created' : 'updated',
            errors,
            entry: { postId, slug, hash: errors.length ? '' : contentHash, images: cache, modified, writtenAt: now() }
        };
    }

    /** Tags still called as in the main language get their name in this language → number of renamed tags */
    function renameTags ({ site, lang, sourceLang, items }) {
        const tags = new Map(items.filter(i => i.langs[lang]).flatMap(i => i.tags).map(t => [t.slug, t]));

        return withSite(site, db => {
            let renamed = 0;

            for (const tag of tags.values()) {
                const source = (tag.names || {})[sourceLang];
                const name = tagName(tag, lang, sourceLang);

                if (!source || name === source) continue;

                const row = db.prepare('SELECT id, name FROM tags WHERE slug = @slug').get({ slug: tag.slug });

                if (!row || row.name !== source || db.prepare('SELECT id FROM tags WHERE name = @name').get({ name })) continue;

                db.prepare('UPDATE tags SET name = @name WHERE id = @id').run({ name, id: row.id });
                renamed++;
            }

            return renamed;
        });
    }

    return { writeItem, renameTags };
}

module.exports = { createWriter, ensureTags, viewSettingsOf, pool };
