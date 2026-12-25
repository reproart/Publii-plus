/**
 * Agent answers are markdown (tables, lists, headings, code). Rendering: marked -> DOMPurify.
 * The sanitizer gets a strict list: no images, frames, forms or styles (nothing loads from the network),
 * links only with http(s)/mailto – the chat opens them in the system browser.
 */
export function escapeHtml (text) {
    return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export const SANITIZE_OPTIONS = {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'span'],
    ALLOWED_ATTR: ['href', 'title', 'align'],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:)/i
};

/** markdown -> safe HTML; parse = marked.parse, sanitize = DOMPurify.sanitize */
export function formatAnswer (text, { parse, sanitize }) {
    const html = parse(String(text || ''), { gfm: true, breaks: true, mangle: false, headerIds: false });
    return sanitize(html, SANITIZE_OPTIONS);
}

/** Lines of a unified diff with a kind for colouring. */
export function diffLines (diff) {
    return String(diff || '').split('\n').filter((l, i, all) => !(i === all.length - 1 && l === '')).map(text => ({
        text,
        kind: text.startsWith('+++') || text.startsWith('---') ? 'file' : text.startsWith('@@') ? 'hunk' : text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : ''
    }));
}

/** [done, running] */
const TOOLS = {
    get_site_info: ['Read website info', 'Reading website info'],
    list_posts: ['Listed posts', 'Listing posts'],
    read_post: ['Read post', 'Reading a post'],
    list_tags: ['Listed tags', 'Listing tags'],
    list_pages: ['Listed pages', 'Listing pages'],
    read_page: ['Read page', 'Reading a page'],
    get_menus: ['Read menus', 'Reading menus'],
    get_theme_settings: ['Read theme settings', 'Reading theme settings'],
    get_site_settings: ['Read website settings', 'Reading website settings'],
    list_theme_files: ['Listed theme files', 'Listing theme files'],
    read_theme_file: ['Read theme file', 'Reading a theme file'],
    fetch_page: ['Opened web page', 'Opening a web page'],
    list_post_images: ['Listed photos', 'Listing photos'],
    check_site: ['Checked the website', 'Checking the website'],
    inbox_status: ['Checked content inbox', 'Checking the content inbox'],
    wp_import_scan: ['Read the WordPress dump', 'Reading the WordPress dump'],
    preview_site: ['Preview', 'Starting the preview'],
    write_alt_texts: ['Alt texts', 'Looking at the pictures'],
    create_post: ['Create post', 'Preparing a post'],
    update_post: ['Update post', 'Preparing a change'],
    create_page: ['Create page', 'Preparing a page'],
    update_page: ['Update page', 'Preparing a change'],
    set_post_images: ['Photos', 'Preparing photos'],
    set_menu: ['Menu', 'Preparing the menu'],
    set_theme_settings: ['Theme settings', 'Preparing theme settings'],
    set_site_settings: ['Website settings', 'Preparing website settings'],
    set_redirects: ['Redirects', 'Preparing redirects'],
    write_theme_file: ['Theme file', 'Preparing a theme file'],
    inbox_import: ['Content inbox', 'Preparing the import'],
    wp_import_run: ['WordPress import', 'Preparing the import'],
    publish_site: ['Publish', 'Preparing to publish']
};

export function toolLabel (name, status) {
    const labels = TOOLS[name];

    if (!labels) return String(name || '').replace(/_/g, ' ');
    return labels[status === 'running' ? 1 : 0];
}

/** Steps in a row (reading, looking up) become one item, so a long task does not bury the answers */
export function groupEntries (entries) {
    const out = [];

    for (const e of entries) {
        if (e.type !== 'tool' || e.title) {
            out.push(e);
            continue;
        }

        const last = out[out.length - 1];

        if (last && last.type === 'steps') last.items.push(e);
        else out.push({ type: 'steps', id: 'steps-' + e.id, items: [e] });
    }

    return out;
}

export const STATUS_LABELS = { pending: 'waiting for you', applied: 'applied', rejected: 'rejected', undone: 'undone', error: 'failed', done: 'done', running: 'working' };

/** The whole chat as markdown (for notes, an e-mail, a bug report) */
export function transcript (entries, title) {
    const parts = title ? [`# ${title}`] : [];

    for (const e of entries) {
        if (e.type === 'user') parts.push('**You:** ' + [e.text, e.images && e.images.length ? `(${e.images.length} ${e.images.length === 1 ? 'image' : 'images'})` : ''].filter(Boolean).join(' '));
        else if (e.type === 'assistant') parts.push('**Agent:** ' + e.text);
        else if (e.type === 'tool' && e.title) parts.push([`**${e.title}** – ${STATUS_LABELS[e.status] || e.status}`, ...(e.details || []).map(d => '- ' + d)].join('\n') + (e.error ? `\n\n${e.error}` : ''));
        else if (e.type === 'tool') parts.push(`_${toolLabel(e.name)}${e.error || e.summary ? ' – ' + (e.error || e.summary) : ''}_`);
        else parts.push(`_${e.text}_`);
    }

    return parts.join('\n\n') + '\n';
}

/** A "Copy" button on every code block; html is already sanitized */
export function withCodeButtons (html) {
    return html.replace(/<pre>/g, '<div class="plus-agent-code"><button type="button" class="plus-agent-copy" data-copy-code>Copy</button><pre>').replace(/<\/pre>/g, '</pre></div>');
}

export function shortNumber (n) {
    if (n < 1000) return String(n || 0);
    if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0).replace(/\.0$/, '') + 'k';
    return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
}
