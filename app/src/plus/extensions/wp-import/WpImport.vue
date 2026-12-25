<template>
    <plus-window
        class="plus-wp"
        title="WordPress import"
        @close="$emit('close')">
        <template slot="subtitle">{{ siteLabel }} · posts, products (properties) and their translations from a WordPress database dump</template>
        <template slot="actions">
            <span
                v-if="info && !running"
                class="plus-window-muted">{{ saving ? 'Saving…' : 'Settings are saved automatically' }}</span>
            <p-button
                v-if="running"
                appearance="outline"
                :disabled="running.stopping"
                :onClick="stop">{{ running.stopping ? 'Stopping…' : 'Stop' }}</p-button>
            <p-button
                v-else-if="info"
                :disabled="!!busy || !canRun"
                :onClick="run">Import {{ total ? plural(total, 'item') : '' }}</p-button>
        </template>

        <div class="plus-wp-body">
            <section class="plus-wp-settings">
                <h3>Database dump</h3>
                <div class="plus-wp-row is-middle">
                    <span
                        class="plus-wp-file"
                        :title="dumpFile">{{ fileName || 'No file chosen' }}</span>
                    <p-button
                        :appearance="info ? 'outline' : 'default'"
                        :disabled="!!busy || !!running"
                        :onClick="chooseFile">{{ info ? 'Choose another…' : 'Choose file…' }}</p-button>
                </div>
                <p
                    v-if="busy === 'scan'"
                    class="plus-window-muted">Reading the dump…</p>
                <p
                    v-if="error"
                    class="plus-window-note">{{ error }}</p>
                <p
                    v-if="!info"
                    class="plus-window-muted">The .sql or .sql.gz file of the WordPress database: from a Duplicator archive (dup-installer/dup-database__….sql), phpMyAdmin or a backup plugin. It is read on this computer only.</p>

                <fieldset
                    v-if="info"
                    class="plus-wp-form"
                    :disabled="!!running">
                    <p class="plus-window-muted">{{ info.scan.site.name || info.scan.site.url }} · {{ info.scan.site.url }}</p>

                    <h3>Languages</h3>
                    <div class="plus-wp-grid is-langs">
                        <span class="plus-window-muted">Language</span>
                        <span class="plus-window-muted">Publii website</span>
                        <span class="plus-window-muted">Path on the domain</span>
                        <template v-for="(conf, lang) in mapping.languages">
                            <strong
                                :key="lang + '-code'"
                                class="plus-wp-code">{{ lang }}</strong>
                            <span
                                v-if="lang === mapping.sourceLanguage"
                                :key="lang + '-site'">{{ siteLabel }} (this website)</span>
                            <select
                                v-else
                                :key="lang + '-site'"
                                v-model="conf.site"
                                :aria-label="'Publii website for ' + lang">
                                <option value="">Do not import</option>
                                <option
                                    v-for="w in websites"
                                    :key="w.site"
                                    :value="w.site">{{ w.name }}</option>
                            </select>
                            <input
                                :key="lang + '-path'"
                                v-model="langPaths[lang]"
                                type="text"
                                placeholder="(root)"
                                :aria-label="'Path on the domain for ' + lang">
                        </template>
                    </div>

                    <h3>What to import</h3>
                    <div
                        v-for="t in mapping.types"
                        :key="t.type"
                        class="plus-wp-type">
                        <label class="plus-wp-check"><input
                            v-model="t.enabled"
                            type="checkbox"> <strong>{{ t.label }}</strong> <span class="plus-window-muted">· {{ t.pages ? `${t.only.length} of ${t.count} picked` : t.count }}</span></label>

                        <div
                            v-if="t.enabled"
                            class="plus-wp-indent">
                            <template v-if="t.pages">
                                <p class="plus-window-muted">Picked pages become posts at the same address; the header of the page becomes title and cover. Shop, contact and similar pages are better made in Publii.</p>
                                <label
                                    v-for="p in shownPages(t)"
                                    :key="p.id"
                                    class="plus-wp-check"
                                    :title="`/${p.slug}/ · ${p.chars} characters`"><input
                                        v-model="t.only"
                                        :value="p.id"
                                        type="checkbox"> {{ p.title }}</label>
                                <button
                                    v-if="t.pages.length > shownPages(t).length || showAll.pages"
                                    type="button"
                                    class="plus-wp-linkbutton"
                                    @click="toggleAll('pages')">{{ showAll.pages ? 'Hide other pages' : `Show ${plural(t.pages.length - shownPages(t).length, 'other page')}` }}</button>
                            </template>

                            <p
                                v-if="fieldsText(t)"
                                class="plus-window-muted">{{ fieldsText(t) }}</p>
                            <label
                                v-if="t.fields && t.fields.propertyRef === 'title'"
                                class="plus-wp-check"><input
                                    v-model="t.stripRefFromTitle"
                                    type="checkbox"> Remove the reference code from the title (it is shown separately)</label>

                            <div
                                class="plus-wp-grid is-tags"
                                :style="{ gridTemplateColumns: `minmax(0, 1.4fr) auto repeat(${activeLangs.length}, minmax(0, 1fr))` }">
                                <span class="plus-window-muted">In WordPress</span>
                                <span class="plus-window-muted">In Publii</span>
                                <span
                                    v-for="lang in activeLangs"
                                    :key="'head-' + lang"
                                    class="plus-window-muted">Tag name, {{ lang }}</span>

                                <template v-for="tag in t.tags">
                                    <span :key="tag.slug + '-name'">All {{ t.label.toLowerCase().replace(/ \(.*/, '') }}</span>
                                    <span
                                        :key="tag.slug + '-action'"
                                        class="plus-window-muted">Tag</span>
                                    <input
                                        v-for="lang in activeLangs"
                                        :key="tag.slug + lang"
                                        type="text"
                                        :value="(tag.names || {})[lang] || ''"
                                        :placeholder="fallbackName(tag, lang)"
                                        :aria-label="`Name of the tag ${tag.slug}, ${lang}`"
                                        @input="setName(tag, lang, $event.target.value)">
                                </template>

                                <template v-for="term in termsOf(t)">
                                    <span
                                        :key="term.key + '-name'"
                                        class="plus-wp-term">{{ term.name }} <span class="plus-window-muted">({{ term.count }})</span></span>
                                    <select
                                        :key="term.key + '-action'"
                                        :value="term.rule.action"
                                        :aria-label="'What becomes of ' + term.name"
                                        @change="setAction(t, term, $event.target.value)">
                                        <option value="tag">Tag</option>
                                        <option value="featured">Featured</option>
                                        <option value="skip">Skip</option>
                                    </select>
                                    <template v-for="lang in activeLangs">
                                        <input
                                            v-if="term.rule.action === 'tag'"
                                            :key="term.key + lang"
                                            type="text"
                                            :value="(term.rule.names || {})[lang] || ''"
                                            :placeholder="fallbackName(term.rule, lang)"
                                            :aria-label="`Name of the tag ${term.name}, ${lang}`"
                                            @input="setName(term.rule, lang, $event.target.value)">
                                        <span
                                            v-else
                                            :key="term.key + lang" />
                                    </template>
                                </template>
                            </div>
                            <button
                                v-if="hiddenTerms(t)"
                                type="button"
                                class="plus-wp-linkbutton"
                                @click="toggleAll(t.type)">{{ showAll[t.type] ? 'Hide' : 'Show' }} {{ plural(hiddenTerms(t), 'skipped category or tag', 'skipped categories and tags') }}</button>
                        </div>
                    </div>

                    <h3>Images</h3>
                    <label class="plus-wp-check"><input
                        v-model="imageSource"
                        type="radio"
                        value="download"> Download from {{ info.scan.site.url || 'the site' }} (it must still be online)</label>
                    <label class="plus-wp-check"><input
                        v-model="imageSource"
                        type="radio"
                        value="folder"> From a copy of wp-content/uploads on this computer</label>
                    <div
                        v-if="imageSource === 'folder'"
                        class="plus-wp-row is-middle plus-wp-indent">
                        <span
                            class="plus-wp-file"
                            :title="uploadsDir">{{ uploadsDir || 'No folder chosen' }}</span>
                        <p-button
                            appearance="outline"
                            :onClick="chooseFolder">Choose…</p-button>
                    </div>

                    <h3>Old addresses</h3>
                    <label class="plus-wp-check"><input
                        v-model="writeRedirects"
                        type="checkbox"> Redirect the old WordPress addresses to the new ones (_redirects file: Netlify, Cloudflare Pages)</label>
                </fieldset>
            </section>

            <section class="plus-wp-results">
                <div
                    v-if="running"
                    class="plus-window-progress"
                    role="status">
                    <strong v-if="running.stopping">Stopping after the current item…</strong>
                    <strong v-else-if="running.phase === 'writing'">{{ progress }}</strong>
                    <strong v-else>{{ running.phase === 'linking' ? 'Linking translations…' : 'Reading the dump…' }}</strong>
                    <progress
                        :max="running.total || 1"
                        :value="running.done" />
                    <span class="plus-window-muted">
                        <template v-if="running.title">{{ running.title }} ({{ running.lang }}). </template>You can close this window – the import goes on while Publii Plus is open.
                    </span>
                </div>

                <div v-if="!info && !running">
                    <h3>What it does</h3>
                    <ul class="plus-wp-list">
                        <li>Creates a Publii post for every published post and product, in every language website, at the same address.</li>
                        <li>Turns the pages you pick (articles) into posts.</li>
                        <li>Takes translations from a bilingual plugin or from TranslatePress.</li>
                        <li>Takes price, reference code and status of properties into the post options of NordicWall.</li>
                        <li>Uploads covers and galleries; turns Google Maps into the [map] shortcode of the Maps plugin.</li>
                        <li>Writes redirects of the old addresses.</li>
                    </ul>
                    <p class="plus-window-muted">You can run it again after changes in WordPress: changed items are updated, posts you edited in Publii are kept.</p>
                </div>

                <template v-if="last && !running">
                    <h3>Last import <span class="plus-window-muted">{{ new Date(last.at).toLocaleString() }}</span></h3>
                    <p>{{ summary }}</p>
                    <p
                        v-if="last.error"
                        class="plus-window-note">{{ last.error }}</p>
                    <details
                        v-if="last.errors && last.errors.length"
                        class="plus-window-note"
                        :open="last.errors.length <= 5">
                        <summary>{{ plural(last.errors.length, 'problem') }}</summary>
                        <ul class="plus-wp-list">
                            <li
                                v-for="(e, i) in last.errors"
                                :key="i">{{ e }}</li>
                        </ul>
                    </details>
                    <p class="plus-window-muted">Next: check the posts, then render and sync each language website.</p>
                </template>

                <template v-if="info">
                    <h3>What will be imported</h3>
                    <table class="plus-wp-table">
                        <thead><tr><th>Type</th><th>Items</th><th>Images</th><th v-for="lang in activeLangs" :key="lang">{{ siteName(mapping.languages[lang].site) }}</th></tr></thead>
                        <tbody>
                            <tr
                                v-for="p in info.preview.types"
                                :key="p.type">
                                <td>{{ typeLabel(p.type) }}</td><td>{{ p.items }}</td><td>{{ p.images }}</td>
                                <td
                                    v-for="lang in activeLangs"
                                    :key="lang">{{ p.langs[lang] || 0 }}</td>
                            </tr>
                        </tbody>
                    </table>
                    <p
                        v-if="info.notImported && info.notImported.length"
                        class="plus-window-note">Not imported: {{ info.notImported.map(t => t.count + ' × ' + t.label).join(', ') }}. Check whether they hold texts you need and create them in Publii.</p>
                    <details v-if="info.sample.length">
                        <summary>Examples</summary>
                        <ul class="plus-wp-list">
                            <li
                                v-for="s in info.sample"
                                :key="s.key">
                                <strong>{{ Object.values(s.titles)[0] }}</strong>
                                <span class="plus-window-muted">/{{ s.slug }}/ · {{ sampleText(s) }}</span>
                            </li>
                        </ul>
                    </details>
                </template>

                <details v-if="redirectsText">
                    <summary>Redirects written by the last import ({{ redirectCount }})</summary>
                    <textarea
                        class="plus-wp-redirects"
                        :value="redirectsText"
                        readonly
                        rows="12"
                        aria-label="Redirects" />
                </details>
            </section>
        </div>
    </plus-window>
</template>

<script>
import PlusWindow from '../../components/PlusWindow.vue';
import { plural, progressText } from '../../components/ask.js';

export default {
    name: 'plus-wp-import',
    components: { 'plus-window': PlusWindow },
    data () {
        return {
            info: null,
            mapping: null,
            langPaths: {},
            imageSource: 'download',
            uploadsDir: '',
            writeRedirects: true,
            dumpFile: '',
            busy: '',
            saving: false,
            error: '',
            running: null,
            clock: Date.now(),
            last: null,
            redirectsText: '',
            showAll: {}
        };
    },
    computed: {
        site () {
            const s = this.$store.state.currentSite;
            return s && s.config ? s.config.name : '';
        },
        siteLabel () {
            const s = this.$store.state.currentSite;
            return s && s.config ? (s.config.displayName || s.config.name) : '';
        },
        fileName () {
            return this.dumpFile.split(/[\\/]/).pop();
        },
        websites () {
            const sites = this.$store.state.sites || {};
            return Object.keys(sites).filter(site => site !== this.site).map(site => ({ site, name: this.siteName(site) }));
        },
        activeLangs () {
            return this.mapping ? Object.keys(this.mapping.languages).filter(l => this.mapping.languages[l].site) : [];
        },
        total () {
            return this.info ? this.info.preview.types.reduce((n, t) => n + t.items, 0) : 0;
        },
        canRun () {
            return this.total > 0 && !this.saving && (this.imageSource !== 'folder' || !!this.uploadsDir);
        },
        progress () {
            return `Importing post ${progressText(this.running.done, this.running.total, this.running.startedAt, this.clock)}`;
        },
        redirectCount () {
            return this.redirectsText.split('\n').filter(l => / 301$/.test(l)).length;
        },
        summary () {
            const l = this.last;

            return [
                l.stopped ? 'Stopped' : '',
                `${l.created} created`, `${l.updated} updated`, `${l.unchanged} unchanged`,
                l.edited ? `${l.edited} kept (edited in Publii)` : '',
                l.renamedTags ? plural(l.renamedTags, 'tag') + ' renamed' : '',
                l.adopted ? plural(l.adopted, 'translation') + ' linked' : '',
                plural(l.redirects, 'redirect')
            ].filter(Boolean).join(' · ') + (l.stopped ? '. Import again to go on with the rest.' : '');
        },
        /** Everything the user sets: a change is saved and updates the preview */
        settings () {
            return JSON.stringify({
                dumpFile: this.dumpFile,
                mapping: this.mapping,
                langPaths: this.langPaths,
                imageSource: this.imageSource,
                uploadsDir: this.uploadsDir,
                writeRedirects: this.writeRedirects
            });
        }
    },
    watch: {
        settings (value) {
            if (!this.info || value === this.savedSettings) return;

            this.saving = true;
            clearTimeout(this.saveTimer);
            this.saveTimer = setTimeout(() => this.save(), 500);
        }
    },
    async mounted () {
        await this.loadStatus().catch(e => { this.error = e.message; });
        this.follow();

        if (this.dumpFile) await this.scan(this.dumpFile);
    },
    beforeDestroy () {
        clearTimeout(this.timer);

        // the last change is not lost when the window is closed right after it
        if (this.saving) {
            clearTimeout(this.saveTimer);
            this.$plus.invoke('wp-import', 'save', this.site, JSON.parse(this.settings)).catch(() => {});
        }
    },
    methods: {
        plural,
        siteName (site) {
            const s = (this.$store.state.sites || {})[site];
            return (s && s.displayName) || site;
        },
        typeLabel (type) {
            const t = this.mapping.types.find(x => x.type === type);
            return t ? t.label : type;
        },
        async loadStatus () {
            const status = await this.$plus.invoke('wp-import', 'status', this.site);

            this.dumpFile = this.dumpFile || status.config.dumpFile || '';
            this.running = status.running;
            this.clock = Date.now();
            this.last = status.last;
            return status;
        },
        /** Progress of the running import – also of one started before this window was opened */
        async follow () {
            clearTimeout(this.timer);

            const was = !!this.running;

            await this.loadStatus().catch(() => {});

            if (this.running) {
                this.timer = setTimeout(() => this.follow(), 1000);
                return;
            }

            this.redirectsText = await this.$plus.invoke('wp-import', 'redirects', this.site).catch(() => '');
            if (was) this.refreshPosts();
        },
        async chooseFile () {
            const file = await this.$plus.invoke('wp-import', 'choose-file');

            if (file) await this.scan(file);
        },
        async chooseFolder () {
            const dir = await this.$plus.invoke('wp-import', 'choose-folder');

            if (dir) this.uploadsDir = dir;
        },
        async scan (file) {
            this.busy = 'scan';
            this.error = '';

            try {
                const info = await this.$plus.invoke('wp-import', 'scan', this.site, file);

                this.dumpFile = info.dumpFile;
                this.mapping = info.mapping;
                this.langPaths = { ...info.langPaths };
                this.imageSource = info.imageSource || 'download';
                this.uploadsDir = info.uploadsDir || '';
                this.writeRedirects = info.writeRedirects !== false;
                this.info = info;
                await this.save();
            } catch (e) {
                this.error = e.message;
            } finally {
                this.busy = '';
            }
        },
        async save () {
            const settings = this.settings;

            try {
                await this.$plus.invoke('wp-import', 'save', this.site, JSON.parse(settings));

                const info = await this.$plus.invoke('wp-import', 'scan', this.site, this.dumpFile);

                this.savedSettings = settings;
                this.info = { ...this.info, preview: info.preview, sample: info.sample, notImported: info.notImported };
            } catch (e) {
                this.error = e.message;
            } finally {
                // changed again in the meantime: the next save is already waiting
                if (settings === this.settings) this.saving = false;
            }
        },
        async run () {
            this.busy = 'run';
            this.error = '';

            try {
                await this.save();

                const result = this.$plus.invoke('wp-import', 'run', this.site, {});

                setTimeout(() => this.follow(), 100);

                const entry = await result;

                this.last = entry;
                this.$bus.$emit('message-display', {
                    message: entry.error ? 'Import failed: ' + entry.error : `${entry.stopped ? 'Import stopped' : 'Imported'}: ${entry.created} created, ${entry.updated} updated.`,
                    type: entry.error || (entry.errors && entry.errors.length) ? 'warning' : 'success',
                    lifeTime: 5
                });
                await this.refreshPosts();
            } catch (e) {
                this.error = e.message;
            } finally {
                this.busy = '';
            }
        },
        stop () {
            this.$plus.invoke('wp-import', 'cancel', this.site).catch(() => {});
            this.running = { ...this.running, stopping: true };
        },
        async refreshPosts () {
            const site = this.site;

            try {
                const data = await this.$plus.invoke('wp-import', 'storeData', site);
                if (this.site === site) this.$store.commit('refreshAfterPostUpdate', data);
            } catch (e) {
                // lists refresh when the website is opened again
            }
        },
        shownPages (t) {
            return this.showAll.pages ? t.pages : t.pages.filter(p => p.article || t.only.includes(p.id));
        },
        /** Name used when the field is empty */
        fallbackName (target, lang) {
            const names = target.names || {};
            return names[lang] ? '' : (target.suggested || {})[lang] || names[this.mapping.sourceLanguage] || target.slug || '';
        },
        termsOf (t) {
            const list = [];
            const counts = {};

            for (const [tax, terms] of Object.entries((this.info.scan.types.find(x => x.type === t.type) || {}).taxonomies || {})) {
                for (const term of terms) counts[tax + ':' + term.slug] = term;
            }

            for (const [key, rule] of Object.entries(t.terms || {})) {
                if (rule.action === 'skip' && !this.showAll[t.type]) continue;

                const term = counts[key] || {};
                list.push({ key, rule, name: term.name || key, count: term.count || 0 });
            }

            return list.sort((a, b) => b.count - a.count);
        },
        hiddenTerms (t) {
            return Object.values(t.terms || {}).filter(r => r.action === 'skip').length;
        },
        toggleAll (type) {
            this.$set(this.showAll, type, !this.showAll[type]);
        },
        setAction (t, term, action) {
            const rule = { ...term.rule, action };

            if (action === 'tag' && !rule.slug) rule.slug = term.key.split(':').slice(1).join(':');
            if (action === 'tag' && !rule.names) rule.names = { [this.mapping.sourceLanguage]: term.name };

            this.$set(t.terms, term.key, rule);
        },
        setName (target, lang, value) {
            if (!target.names) this.$set(target, 'names', {});
            this.$set(target.names, lang, value);
        },
        fieldsText (t) {
            const f = t.fields || {};
            const parts = [];

            if (f.price) parts.push(`price ← ${f.price}`);
            if (f.propertyRef) parts.push(`reference code ← ${f.propertyRef === 'title' ? 'end of the title' : f.propertyRef}`);
            if (f.propertyStatus) parts.push(`status ← ${f.propertyStatus.meta}`);
            if (t.gallery) parts.push(`gallery ← ${t.gallery}`);
            return parts.length ? 'Post options: ' + parts.join(', ') : '';
        },
        sampleText (s) {
            const v = s.viewSettings || {};
            return [v.price ? '€' + v.price : '', v.propertyRef, v.propertyStatus, s.gallery ? s.gallery + ' photos' : '', s.tags.join(', ')].filter(Boolean).join(' · ');
        }
    }
};
</script>

<style>
.plus-wp-body {
    display: flex;
    flex: 1;
    min-height: 0;
}

.plus-wp-settings,
.plus-wp-results {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    overflow-y: auto;
    padding: var(--space-6);
}

.plus-wp-settings {
    border-right: 1px solid var(--color-border-subtle);
    flex: 1 1 56%;
    min-width: 0;
}

.plus-wp-results {
    flex: 1 1 44%;
    font-size: var(--font-size-ui-sm);
    min-width: 0;
}

.plus-wp-form {
    border: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    min-width: 0;
    padding: 0;
}

.plus-wp-form:disabled {
    opacity: 0.6;
}

.plus-wp-row {
    display: flex;
    gap: var(--space-2);
}

.plus-wp-row.is-middle {
    align-items: center;
}

.plus-wp-file {
    flex: 1;
    font-size: var(--font-size-ui-sm);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.plus-wp-grid {
    align-items: center;
    display: grid;
    font-size: var(--font-size-ui-sm);
    gap: var(--space-1) var(--space-2);
}

.plus-wp-grid.is-langs {
    grid-template-columns: auto minmax(0, 2fr) minmax(0, 1fr);
}

.plus-wp-grid input,
.plus-wp-grid select {
    min-width: 0;
    width: 100%;
}

.plus-wp-code {
    text-transform: uppercase;
}

.plus-wp-term {
    overflow-wrap: anywhere;
}

.plus-wp-type {
    padding-bottom: var(--space-3);
}

.plus-wp-check {
    display: block;
    font-size: var(--font-size-ui-sm);
    padding: var(--space-1) 0;
}

.plus-wp-indent {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-1) 0 0 var(--space-6);
}

.plus-wp-row.plus-wp-indent {
    flex-direction: row;
}

.plus-wp-linkbutton {
    background: none;
    border: 0;
    color: var(--color-primary);
    cursor: pointer;
    font: inherit;
    font-size: var(--font-size-ui-sm);
    padding: var(--space-1) 0;
    text-align: left;
}

.plus-wp-list {
    margin: var(--space-1) 0;
    padding-left: var(--space-6);
}

.plus-wp-table {
    border-collapse: collapse;
}

.plus-wp-table th {
    font-weight: var(--font-weight-semibold);
    text-align: left;
}

.plus-wp-table th,
.plus-wp-table td {
    border-bottom: 1px solid var(--color-border-subtle);
    padding: var(--space-1) var(--space-3) var(--space-1) 0;
}

.plus-window .plus-wp-redirects {
    font-family: var(--font-family-mono, monospace);
    font-size: var(--font-size-ui-xs);
    margin-top: var(--space-2);
    width: 100%;
}
</style>
