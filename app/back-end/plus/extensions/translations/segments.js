/**
 * Translations – post text split into pieces the model translates, and put back together.
 * Everything that is not a translatable piece (code blocks, separators, JSON structure, block settings)
 * stays exactly as it was.
 *
 *   markdown    paragraphs / blocks separated by blank lines; fenced code blocks are kept
 *   tinymce     HTML split at top-level element boundaries (pieces up to ~4000 characters); <pre> kept
 *   both        parts without text (galleries, [map …]) are kept; only the alt texts of their images are translated
 *   blockeditor text fields of the blocks: paragraph, header, list, quote, table cells, image/gallery
 *               captions and alt texts, table of contents, HTML blocks; code, embeds, separators kept
 *
 * Memory: { key(source part): its translation }. Parts found there are not sent to the model again – so a new photo
 * or one changed paragraph does not replace the rest of the translation (often corrected or written by a person).
 */
const crypto = require('crypto');

const MAX_PIECE = 4000;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

// [map lat=1 lng=2 zoom=15]: only unquoted values, so no text for readers ([contact-form message="…"] has some)
const PLAIN_SHORTCODE = /\[[a-z][\w-]*(?:\s+[\w-]+=[^\s"'\]]+)+\s*\]/gi;
const hasText = s => /[\p{L}]/u.test(String(s || '').replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(PLAIN_SHORTCODE, ' '));

const ALT = /(<img\b[^>]*?\salt=")([^"]*)(")/gi;
const isCode = text => /^\s*(?:<(?:pre|script|style|code)\b|```|~~~)/i.test(text);
const attrValue = v => String(v).replace(/<[^>]*>/g, '').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/\s+/g, ' ').trim();

/**
 * Alt texts of images outside the translated parts (a gallery is markup only, the model does not need to see it):
 * every different text once – photos of a gallery often share it.
 */
function altTexts (parts) {
    const found = new Set();

    for (const p of parts) {
        if (p.translate || p.done || isCode(p.text)) continue;
        for (const m of p.text.matchAll(ALT)) if (hasText(m[2])) found.add(m[2]);
    }

    return [...found];
}

/** Markdown: [{ text, translate }] parts whose concatenation is the original text */
function markdownParts (text) {
    return mergeSmall(rawMarkdown(text));
}

function rawMarkdown (text) {
    const parts = [];
    const lines = String(text || '').split(/(\n)/);
    let buffer = '';
    let inFence = false;
    let fence = '';

    const flush = translate => {
        if (buffer) parts.push({ text: buffer, translate: translate && hasText(buffer) });
        buffer = '';
    };

    // re-join into lines keeping the newline characters
    const rows = [];

    for (let i = 0; i < lines.length; i += 2) rows.push(lines[i] + (lines[i + 1] || ''));

    for (const row of rows) {
        const m = row.match(/^\s*(```+|~~~+)/);

        if (!inFence && m) {
            flush(true);
            inFence = true;
            fence = m[1];
            buffer = row;
            continue;
        }

        if (inFence) {
            buffer += row;

            if (row.trim().startsWith(fence)) {
                flush(false);
                inFence = false;
            }

            continue;
        }

        if (!row.trim()) {
            flush(true);
            parts.push({ text: row, translate: false });
            continue;
        }

        buffer += row;
    }

    flush(!inFence);
    return parts;
}

/** HTML: split at depth 0 between elements; <pre>/<script>/<style> parts are not translated */
function htmlParts (html) {
    return mergeSmall(rawHtml(html));
}

function rawHtml (html) {
    const source = String(html || '');
    const parts = [];
    const re = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
    let depth = 0;
    let start = 0;
    let rawUntil = null;
    let m;

    while ((m = re.exec(source))) {
        const tag = (m[1] || '').toLowerCase();
        const closing = m[0].startsWith('</');
        const selfClosing = /\/>$/.test(m[0]) || VOID.has(tag) || m[0].startsWith('<!--');

        if (rawUntil) {
            if (closing && tag === rawUntil) {
                rawUntil = null;
                depth--;
            } else {
                continue;
            }
        } else if (!selfClosing) {
            if (closing) depth = Math.max(0, depth - 1);
            else {
                depth++;
                if (['pre', 'script', 'style', 'code'].includes(tag) && depth === 1) rawUntil = tag;
            }
        }

        if (depth === 0) {
            const end = m.index + m[0].length;
            const piece = source.slice(start, end);
            parts.push({ text: piece, translate: !/^\s*<(pre|script|style|code)\b/i.test(piece) && hasText(piece) });
            start = end;
        }
    }

    if (start < source.length) parts.push({ text: source.slice(start), translate: hasText(source.slice(start)) });

    return parts;
}

/** Join neighbouring translatable parts up to MAX_PIECE characters (fewer, more natural pieces) */
function mergeSmall (parts) {
    const out = [];

    for (const p of parts) {
        const last = out[out.length - 1];

        if (last && last.translate && (p.translate || !p.text.trim()) && last.text.length + p.text.length <= MAX_PIECE) {
            last.text += p.text;
        } else {
            out.push({ ...p });
        }
    }

    // trailing whitespace stays outside the piece the model sees
    return out.flatMap(p => {
        if (!p.translate) return [p];

        const m = p.text.match(/^(\s*)([\s\S]*?)(\s*)$/);
        return [m[1] && { text: m[1], translate: false }, { text: m[2], translate: true }, m[3] && { text: m[3], translate: false }].filter(Boolean);
    });
}

/** Block editor: list of { get, set } accessors to text fields */
function blockFields (blocks, withEmpty = false) {
    const fields = [];
    const field = (obj, key, kind = 'html') => {
        if (obj && typeof obj[key] === 'string' && (withEmpty || hasText(obj[key]))) {
            // Publii's block renderer does not escape quotes in alt texts
            fields.push({ kind, get: () => obj[key], set: v => { obj[key] = kind === 'alt' ? String(v).replace(/"/g, '\'').replace(/\s+/g, ' ').trim() : v; } });
        }
    };

    for (const block of blocks) {
        if (!block || block.content === undefined || block.content === null) continue;

        switch (block.type) {
            case 'publii-paragraph':
            case 'publii-header':
            case 'publii-list':
            case 'publii-html':
                field(block, 'content');
                break;
            case 'publii-quote':
                field(block.content, 'text');
                field(block.content, 'author', 'text');
                break;
            case 'publii-image':
                field(block.content, 'caption');
                field(block.content, 'alt', 'alt');
                break;
            case 'publii-gallery':
                (block.content.images || []).forEach(img => {
                    field(img, 'caption');
                    field(img, 'alt', 'alt');
                });
                break;
            case 'publii-table':
                (block.content.headers || []).forEach((v, i, arr) => field(arr, i));
                (block.content.rows || []).forEach(row => (row || []).forEach((v, i, arr) => field(arr, i)));
                break;
            case 'publii-toc':
                field(block.content, 'title', 'text');
                field(block.content, 'toc');
                break;
            // publii-code, publii-embed, publii-separator, publii-readmore: nothing to translate
        }
    }

    return fields;
}

/** Memory key of a source text (white space does not matter) */
const keyOf = (text, kind = '') => crypto.createHash('sha256').update(kind + '\0' + String(text).replace(/\s+/g, ' ').replace(/> </g, '><').trim()).digest('hex').slice(0, 20);

const rawParts = (text, editor) => (editor === 'markdown' ? rawMarkdown(text) : rawHtml(text));
const joined = parts => parts.map(p => p.text).join('');
/** Empty paragraphs and headings of the editor: they do not separate texts and do not count */
const isEmpty = text => !/<(img|figure|iframe|video|audio|hr|table|input|pre|script|style|code|!--)\b|<!--/i.test(text) && !text.replace(/<[^>]*>|&nbsp;|\u00a0/g, '').trim();
const glue = (texts, editor) => texts.map(t => t.trim()).join(editor === 'markdown' ? '\n\n' : '\n');

/** Stretches of text between galleries, maps, code: [{ start, end }] indexes into raw parts, from text to text */
function textRuns (parts) {
    const runs = [];
    let run = null;

    parts.forEach((p, i) => {
        if (p.translate) {
            if (!run) runs.push(run = { start: i, end: i });
            run.end = i;
        } else if (!isEmpty(p.text)) {
            run = null;
        }
    });

    return runs;
}

/** Raw parts with the known translations put in (done: not translated any more) */
function withMemory (parts, memory) {
    const out = parts.map(p => ({ ...p }));

    const put = (start, end, value) => {
        const m = joined(parts.slice(start, end + 1)).match(/^(\s*)[\s\S]*?(\s*)$/);

        out[start] = { text: m[1] + value + m[2], translate: false, done: true };
        for (let i = start + 1; i <= end; i++) out[i] = { text: '', translate: false, done: true };
    };

    for (const { start, end } of textRuns(parts)) {
        for (let i = start; i <= end; i++) {
            if (!parts[i].translate) continue;

            // the longest known stretch first: a paragraph, a section or the whole text between two galleries
            for (let last = end; last >= i; last--) {
                const known = parts[last].translate ? memory[keyOf(joined(parts.slice(i, last + 1).filter(p => p.translate || !p.text.trim())))] : undefined;

                if (known !== undefined) {
                    put(i, last, known);
                    i = last;
                    break;
                }
            }
        }
    }

    return out;
}

/** What a part is – the same kinds in the same order mean that two texts match paragraph by paragraph */
function kindOf (text, editor) {
    const t = text.trim();

    if (editor === 'markdown') return ((/^(#{1,6}(?=\s)|[-*+](?=\s)|\d+[.)](?=\s)|>|\|)/.exec(t) || [''])[0]).replace(/^#+$/, 'h').replace(/^[-*+]$/, '-').replace(/^\d+[.)]$/, '1');
    return ((/^<([a-z][\w-]*)/i.exec(t) || ['', ''])[1]).toLowerCase().replace(/^div$/, 'p').replace(/^h[1-6]$/, 'h');
}

const isHeading = kind => kind === 'h';

/**
 * Which stretch of the translation belongs to which stretch of the source: lists of texts → [[source texts, target texts]].
 * Paragraph by paragraph inside sections (heading to heading) that have the same shape; extra paragraphs at the end of a
 * translated section stay with its last paragraph; a section of another shape is one stretch, as is a text whose
 * headings differ.
 */
function matchTexts (a, b, editor) {
    const kinds = list => list.map(t => kindOf(t, editor));
    const sections = list => {
        const out = [[]];
        for (const t of list) { if (isHeading(kindOf(t, editor))) out.push([]); out[out.length - 1].push(t); }
        return out;
    };
    const headings = list => kinds(list).filter(isHeading).join();

    if (headings(a) !== headings(b)) return [[a, b]];

    const [sa, sb] = [sections(a), sections(b)];

    return sa.flatMap((from, i) => {
        const to = sb[i];
        const [ka, kb] = [kinds(from), kinds(to)];

        if (!from.length && !to.length) return [];
        // text only on one side before the first heading: no telling where it belongs
        if (!from.length || !to.length) return [[from, to]];
        if (ka.length <= kb.length && ka.every((k, n) => k === kb[n])) return from.map((t, n) => [[t], n === from.length - 1 ? to.slice(n) : [to[n]]]);
        if (isHeading(ka[0]) && from.length > 1 && to.length > 1) return [[[from[0]], [to[0]]], [from.slice(1), to.slice(1)]];
        return [[from, to]];
    });
}

/**
 * Memory from a text and its translation (made by the model or by a person).
 * Remembered paragraph by paragraph where both texts have the same shape, else by sections or as a whole (matchTexts):
 * a changed photo keeps all of the translation, a changed paragraph the rest of it.
 * @param {boolean} [o.foreign]  the translation was not written by us: its internal links are ids of the other website – skipped
 */
function align (source, target, editor, { foreign = false } = {}) {
    const memory = {};
    const usable = text => !!text && !(foreign && /#INTERNAL_LINK#/.test(text));
    const add = (from, to, kind) => { if (usable(to) && hasText(from)) memory[keyOf(from, kind)] = to.trim(); };

    if (editor === 'blockeditor') {
        const read = text => { try { const b = JSON.parse(text); return Array.isArray(b) ? b : null; } catch (e) { return null; } };
        const [a, b] = [read(source), read(target)];

        if (!a || !b || a.map(x => x && x.type).join() !== b.map(x => x && x.type).join()) return memory;

        // field by field, also where one side is empty: the positions must match
        const [fa, fb] = [blockFields(a, true), blockFields(b, true)];

        if (fa.length === fb.length) fa.forEach((f, i) => add(f.get(), fb[i].get(), f.kind));
        return memory;
    }

    const [a, b] = [rawParts(source, editor), rawParts(target, editor)];
    const [ra, rb] = [textRuns(a), textRuns(b)];

    if (ra.length === rb.length) {
        ra.forEach((run, i) => {
            const texts = (parts, r) => parts.slice(r.start, r.end + 1).filter(p => p.translate).map(p => p.text);
            const pairs = matchTexts(texts(a, run), texts(b, rb[i]), editor);

            // text without a counterpart would get lost: remember the whole stretch instead
            if (pairs.some(([from, to]) => !from.length || !to.length)) add(glue(texts(a, run), editor), glue(texts(b, rb[i]), editor));
            else for (const [from, to] of pairs) add(glue(from, editor), glue(to, editor));
        });
    }

    const alts = parts => parts.filter(p => !p.translate && !isCode(p.text)).flatMap(p => [...p.text.matchAll(ALT)].map(m => m[2]));
    const [aa, ab] = [alts(a), alts(b)];

    if (aa.length === ab.length) aa.forEach((alt, i) => add(alt, ab[i], 'alt'));
    return memory;
}

/**
 * @param {object} [memory]  known translations, see align()
 * @returns {{ pieces: string[], rebuild(translated: string[]): string }}
 */
function segment (text, editor, memory = {}) {
    if (editor === 'blockeditor') {
        let blocks;

        try {
            blocks = JSON.parse(text);
        } catch (e) {
            blocks = null;
        }

        if (!Array.isArray(blocks)) return { pieces: [], rebuild: () => text };

        const all = blockFields(blocks);
        const known = f => memory[keyOf(f.get(), f.kind)];
        const fields = all.filter(f => known(f) === undefined);
        const kept = all.filter(f => known(f) !== undefined).map(f => [f, known(f)]);

        return {
            pieces: fields.map(f => f.get()),
            rebuild: translated => {
                fields.forEach((f, i) => f.set(translated[i]));
                kept.forEach(([f, value]) => f.set(value));
                return JSON.stringify(blocks);
            }
        };
    }

    const parts = mergeSmall(withMemory(rawParts(text, editor), memory));
    const index = parts.map((p, i) => (p.translate ? i : -1)).filter(i => i > -1);
    const allAlts = altTexts(parts);
    const alts = allAlts.filter(alt => memory[keyOf(alt, 'alt')] === undefined);

    return {
        pieces: [...index.map(i => parts[i].text), ...alts],
        rebuild: translated => {
            const altOf = new Map(allAlts.map(alt => [alt, attrValue(memory[keyOf(alt, 'alt')] || '')]));
            alts.forEach((alt, i) => altOf.set(alt, attrValue(translated[index.length + i])));

            const out = parts.map(p => p.translate || p.done || isCode(p.text) ? p.text : p.text.replace(ALT, (m, before, alt, after) => before + (altOf.get(alt) || alt) + after));
            index.forEach((partIndex, i) => { out[partIndex] = translated[i]; });
            return out.join('');
        }
    };
}

module.exports = { segment, align, keyOf, markdownParts, htmlParts, hasText };
