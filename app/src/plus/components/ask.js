/**
 * A question in Publii's own dialog → Promise<boolean>. Not window.confirm(): on Windows Electron's native dialog
 * leaves the text fields of the window without focus.
 */
export function ask (vm, message, { ok = 'Continue', danger = false } = {}) {
    const escaped = String(message).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    return new Promise(resolve => {
        vm.$bus.$emit('confirm-display', { message: escaped, dialogLabel: 'Question', okLabel: ok, isDanger: danger, okClick: () => resolve(true), cancelClick: () => resolve(false) });
    });
}

/** 1 post, 2 posts */
export function plural (n, one, many = one + 's') {
    return `${n} ${n === 1 ? one : many}`;
}

/** Progress of a long run: "12 of 130 · about 4 min left" */
export function progressText (done, total, startedAt, now = Date.now()) {
    if (!total) return '';

    const text = `${Math.min(done, total)} of ${total}`;
    const elapsed = now - startedAt;

    if (!startedAt || done < 3 || elapsed < 5000 || done >= total) return text;

    const seconds = elapsed / done * (total - done) / 1000;
    return `${text} · about ${seconds < 90 ? Math.max(5, Math.round(seconds / 5) * 5) + ' s' : Math.round(seconds / 60) + ' min'} left`;
}
