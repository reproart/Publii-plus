/**
 * Images of a post in Publii's visual editor (TinyMCE) markup: the featured image, the first gallery
 * (<div class="gallery" …><figure class="gallery__item"><a href="#DOMAIN_NAME#gallery/x.jpg" data-size="WxH">
 * <img src="#DOMAIN_NAME#gallery/x-thumbnail.jpg" alt …></a></figure>…</div>) and images in the text.
 */
const GALLERY_RE = /<div class="gallery"[^>]*>[\s\S]*?<\/figure>\s*<\/div>/;

const attr = (tag, name) => {
    const m = new RegExp('\\s' + name + '="([^"]*)"').exec(tag);
    return m ? m[1] : '';
};

const local = url => String(url || '').replace(/^#DOMAIN_NAME#/, '');

/** → { columns, items: [{ file, thumb, size, alt, thumbSize }] } of the first gallery, or null */
function readGallery (html) {
    const m = GALLERY_RE.exec(String(html || ''));

    if (!m) return null;

    const items = [];
    const re = /<figure class="gallery__item"[^>]*>\s*<a\b([^>]*)>\s*<img\b([^>]*)>/g;
    let f;

    while ((f = re.exec(m[0]))) {
        const w = parseInt(attr(f[2], 'width'), 10);
        const h = parseInt(attr(f[2], 'height'), 10);

        items.push({
            file: local(attr(f[1], 'href')),
            thumb: local(attr(f[2], 'src')),
            size: attr(f[1], 'data-size'),
            alt: attr(f[2], 'alt'),
            thumbSize: w && h ? { width: w, height: h } : null
        });
    }

    return { columns: parseInt(attr(m[0].slice(0, m[0].indexOf('>') + 1), 'data-columns'), 10) || 3, items };
}

/** Local images in the text outside the gallery: file names */
function contentImages (html) {
    const text = String(html || '').replace(GALLERY_RE, '');
    const out = [];
    text.replace(/<img\b[^>]*\bsrc="#DOMAIN_NAME#([^"]+)"/g, (all, file) => { out.push(file); return all; });
    return out;
}

const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function galleryHtml (items, columns = 3) {
    const figures = items.map(i => {
        const dims = i.thumbSize && i.thumbSize.width ? ` height="${i.thumbSize.height}" width="${i.thumbSize.width}"` : '';
        return `<figure class="gallery__item"><a href="#DOMAIN_NAME#${esc(i.file)}" data-size="${esc(i.size || '')}"><img src="#DOMAIN_NAME#${esc(i.thumb || i.file)}" alt="${esc(i.alt)}"${dims} /></a></figure>`;
    });

    return `<div class="gallery" data-is-empty="false" data-translation="Add images" data-columns="${columns}">${figures.join('')}</div>`;
}

/** The text with its first gallery replaced (or a new gallery before a [map] paragraph / at the end); no items → removed */
function replaceGallery (html, items, columns) {
    const text = String(html || '');
    const markup = items.length ? galleryHtml(items, columns) : '';

    if (GALLERY_RE.test(text)) return text.replace(GALLERY_RE, markup);
    if (!markup) return text;

    const map = text.search(/<p>\s*\[map[\s\]]/);
    return map >= 0 ? text.slice(0, map) + markup + '\n' + text.slice(map) : text.replace(/\s*$/, '\n') + markup;
}

module.exports = { readGallery, contentImages, galleryHtml, replaceGallery, GALLERY_RE };
