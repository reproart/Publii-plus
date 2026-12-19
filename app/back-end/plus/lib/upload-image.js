/**
 * Publii's own image upload (copy + responsive versions + gallery thumbnail) for extensions, from a buffer.
 * → { filename, thumb, size, thumbSize }: paths relative to the post's media folder (e.g. "gallery/x.jpg").
 * postId 'website' (imageType 'optionImages'): the website's folder input/media/website (theme option images).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

async function uploadImage (app, site, postId, buffer, name, imageType) {
    const ImageUploaderEvents = require('../../events/image-uploader.js');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publii-plus-upload-'));
    const file = path.join(tmpDir, String(name || 'image').replace(/[^\w.-]+/g, '-') || 'image');

    try {
        fs.writeFileSync(file, buffer);

        const result = await ImageUploaderEvents.prototype.uploadImage.call(null, app, { id: postId, site, path: file, imageType });
        const saved = result && result.baseImage && result.baseImage.newPath;

        if (!saved) throw new Error(`image "${name}" could not be processed`);

        const media = postId === 'website'
            ? path.join(app.sitesDir, site, 'input', 'media', 'website')
            : path.join(app.sitesDir, site, 'input', 'media', 'posts', String(postId));
        const rel = path.relative(media, saved).split(path.sep).join('/');
        const thumbUrl = Array.isArray(result.thumbnailPath) ? result.thumbnailPath[0] : result.thumbnailPath;
        const thumb = imageType === 'galleryImages' && thumbUrl ? path.posix.join(path.posix.dirname(rel), path.posix.basename(String(thumbUrl))) : '';
        const size = Array.isArray(result.baseImage.size) ? result.baseImage.size.join('x') : '';

        return { filename: rel, thumb, size, thumbSize: result.thumbnailDimensions || null };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

module.exports = { uploadImage };
