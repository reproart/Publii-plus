<template>
    <div
        class="plus-wp"
        role="dialog"
        aria-label="WordPress import">
        <header class="plus-wp-header">
            <div class="plus-wp-title">
                <strong>WordPress import</strong>
                <span class="plus-wp-muted">{{ siteLabel }} · posts, products (properties) and their translations from a WordPress database dump</span>
            </div>
            <div class="plus-wp-actions">
                <p-button
                    v-if="info"
                    appearance="outline"
                    :disabled="!!busy || running"
                    :onClick="save">Save settings</p-button>
                <p-button
                    v-if="info"
                    :loading="busy === 'run' || running"
                    :disabled="!!busy || running || !canRun"
                    :onClick="run">Import now</p-button>
                <p-button
                    appearance="clean"
                    :onClick="() => $emit('close')">Close</p-button>
            </div>
        </header>

        <div class="plus-wp-body">
            <section class="plus-wp-settings">
                <h3>Database dump</h3>
                <p class="plus-wp-muted">The .sql or .sql.gz file of the WordPress database: inside a Duplicator archive (dup-installer/dup-database__….sql), or an export from phpMyAdmin / a backup plugin. It is read on this computer only.</p>
                <div class="plus-wp-row">
                    <input
                        class="plus-wp-path"
                        :value="dumpFile"
                        readonly
                        placeholder="No file chosen">
                    <p-button
                        appearance="outline"
                        :disabled="!!busy || running"
                        :onClick="chooseFile">Choose file…</p-button>
                </div>
                <p
                    v-if="busy === 'scan'"
                    class="plus-wp-muted">Reading the dump…</p>
                <p
                    v-if="error"
                    class="plus-wp-warning">{{ error }}</p>

                <template v-if="info">
                    <p class="plus-wp-muted">
                        <strong>{{ info.scan.site.name || info.scan.site.url }}</strong> · {{ info.scan.site.url }} · language {{ info.scan.site.language }}
                        <template v-if="info.scan.site.theme"> · theme {{ info.scan.site.theme }}</template>
                    </p>

                    <h3>Languages</h3>
                    <div
                        v-for="(conf, lang) in mapping.languages"
                        :key="lang"
                        class="plus-wp-lang">
                        <div class="plus-wp-row">
                            <strong class="plus-wp-code">{{ lang }}</strong>
                            <span
                                v-if="lang === mapping.sourceLanguage"
                                class="plus-wp-muted">main language (regular WordPress fields) → this website</span>
                            <span
                                v-else
                                class="plus-wp-muted">second language (fields {{ conf.prefix }}…)</span>
                        </div>
                        <div class="plus-wp-row">
                            <label class="plus-wp-field">Publii website
                                <select
                                    v-model="conf.site"
                                    :disabled="lang === mapping.sourceLanguage">
                                    <option value="">Do not import</option>
                                    <option
                                        v-for="s in websites"
                                        :key="s.site"
                                        :value="s.site">{{ s.name }} ({{ s.site }})</option>
                                </select></label>
                            <label class="plus-wp-field plus-wp-narrow">Path on the domain
                                <input
                                    v-model="langPaths[lang]"
                                    placeholder="(root)"></label>
                        </div>
                    </div>

                    <h3>What to import</h3>
                    <div
                        v-for="t in mapping.types"
                        :key="t.type"
                        class="plus-wp-type">
                        <label class="plus-wp-check"><input
                            v-model="t.enabled"
                            type="checkbox">
                            <strong>{{ t.label }}</strong> <span class="plus-wp-muted">· {{ t.count }} published · old addresses {{ t.urlPrefix }}…</span></label>

                        <template v-if="t.enabled">
                            <p
                                v-if="fieldsText(t)"
                                class="plus-wp-muted plus-wp-indent">{{ fieldsText(t) }}</p>
                            <div
                                v-if="t.pages"
                                class="plus-wp-indent">
                                <p class="plus-wp-muted">Picked pages become posts with the tag below, at the same address. The page builder's header is taken as title and cover. Shop, contact and similar pages are better made in Publii.</p>
                                <label
                                    v-for="p in t.pages"
                                    :key="p.id"
                                    class="plus-wp-check plus-wp-page"><input
                                        v-model="t.only"
                                        :value="p.id"
                                        type="checkbox"> {{ p.title }} <span class="plus-wp-muted">/{{ p.slug }}/ · {{ p.chars }} characters</span></label>
                            </div>
                            <label
                                v-if="t.fields && t.fields.propertyRef === 'title'"
                                class="plus-wp-check plus-wp-indent"><input
                                    v-model="t.stripRefFromTitle"
                                    type="checkbox"> Remove the reference code from the title (it is shown separately)</label>

                            <div
                                v-for="tag in t.tags"
                                :key="tag.slug"
                                class="plus-wp-indent">
                                <span class="plus-wp-muted">Tag for every item (slug {{ tag.slug }})</span>
                                <div class="plus-wp-row">
                                    <label
                                        v-for="lang in activeLangs"
                                        :key="lang"
                                        class="plus-wp-field">{{ lang }}
                                        <input
                                            :value="(tag.names || {})[lang] || ''"
                                            @input="setName(tag, lang, $event.target.value)"></label>
                                </div>
                            </div>

                            <div
                                v-for="term in termsOf(t)"
                                :key="term.key"
                                class="plus-wp-term plus-wp-indent">
                                <div class="plus-wp-row">
                                    <span class="plus-wp-term-name">{{ term.name }} <span class="plus-wp-muted">({{ term.count }})</span></span>
                                    <select
                                        :value="term.rule.action"
                                        @change="setAction(t, term, $event.target.value)">
                                        <option value="tag">Tag</option>
                                        <option value="featured">Mark as featured</option>
                                        <option value="skip">Skip</option>
                                    </select>
                                </div>
                                <div
                                    v-if="term.rule.action === 'tag'"
                                    class="plus-wp-row">
                                    <label
                                        v-for="lang in activeLangs"
                                        :key="lang"
                                        class="plus-wp-field">{{ lang }}
                                        <input
                                            :value="(term.rule.names || {})[lang] || ''"
                                            @input="setName(term.rule, lang, $event.target.value)"></label>
                                </div>
                            </div>
                            <button
                                v-if="hiddenTerms(t)"
                                type="button"
                                class="plus-wp-linkbutton plus-wp-indent"
                                @click="toggleAll(t.type)">{{ showAll[t.type] ? 'Hide' : 'Show' }} {{ hiddenTerms(t) }} skipped tags/categories</button>
                        </template>
                    </div>

                    <h3>Images</h3>
                    <label class="plus-wp-check"><input
                        v-model="imageSource"
                        type="radio"
                        value="download"> Download from {{ info.scan.site.url || 'the site' }} (the site must still be online)</label>
                    <label class="plus-wp-check"><input
                        v-model="imageSource"
                        type="radio"
                        value="folder"> From a local copy of wp-content/uploads</label>
                    <div
                        v-if="imageSource === 'folder'"
                        class="plus-wp-row plus-wp-indent">
                        <input
                            class="plus-wp-path"
                            :value="uploadsDir"
                            readonly
                            placeholder="Choose the uploads folder">
                        <p-button
                            appearance="outline"
                            :onClick="chooseFolder">Choose…</p-button>
                    </div>

                    <h3>Old addresses</h3>
                    <label class="plus-wp-check"><input
                        v-model="writeRedirects"
                        type="checkbox"> Write redirects of the old WordPress addresses to the _redirects file of this website (Netlify, Cloudflare Pages)</label>
                </template>
            </section>

            <section class="plus-wp-results">
                <div
                    v-if="!info"
                    class="plus-wp-help">
                    <p>Choose the database dump of the WordPress site. The import:</p>
                    <ul>
                        <li>creates a Publii post for every published post and product, in every language website (same slug);</li>
                        <li>takes translations from a bilingual plugin's fields or from TranslatePress;</li>
                        <li>takes the price, reference code and status of properties into the post options of NordicWall;</li>
                        <li>turns the pages you pick (articles) into posts;</li>
                        <li>uploads the featured image and the product gallery through Publii (responsive images, thumbnails);</li>
                        <li>turns Google Maps embeds into the [map] shortcode of the Maps plugin;</li>
                        <li>writes redirects of the old addresses, and marks imported translations as up to date in Translations.</li>
                    </ul>
                    <p class="plus-wp-muted">Run it again after changes in WordPress: changed items are updated, posts you edited in Publii are kept.</p>
                </div>

                <template v-else>
                    <div
                        v-if="running"
                        class="msg msg-info">
                        <template v-if="running.phase === 'writing'">Importing {{ running.done }} of {{ running.total }}: {{ running.title }} ({{ running.lang }})…</template>
                        <template v-else-if="running.phase === 'linking'">Linking translations…</template>
                        <template v-else>Reading the dump…</template>
                    </div>

                    <h3>Preview</h3>
                    <table class="plus-wp-table">
                        <thead><tr><th>Type</th><th>Items</th><th>Images</th><th v-for="lang in activeLangs" :key="lang">{{ lang }}</th></tr></thead>
                        <tbody>
                            <tr
                                v-for="p in info.preview.types"
                                :key="p.type">
                                <td>{{ p.type }}</td><td>{{ p.items }}</td><td>{{ p.images }}</td>
                                <td
                                    v-for="lang in activeLangs"
                                    :key="lang">{{ p.langs[lang] || 0 }}</td>
                            </tr>
                        </tbody>
                    </table>
                    <p
                        v-if="info.notImported && info.notImported.length"
                        class="plus-wp-warning">Not imported: {{ info.notImported.map(t => t.count + ' × ' + t.label).join(', ') }}. Check whether they hold texts you need and create them in Publii.</p>
                    <p class="plus-wp-muted">Saving the settings updates the preview.</p>
                    <ul class="plus-wp-sample">
                        <li
                            v-for="s in info.sample"
                            :key="s.key">
                            <strong>{{ Object.values(s.titles)[0] }}</strong>
                            <span class="plus-wp-muted">/{{ s.slug }}/ · {{ sampleText(s) }}</span>
                        </li>
                    </ul>

                    <template v-if="last">
                        <h3>Last import</h3>
                        <div class="plus-wp-entry">
                            <div>{{ new Date(last.at).toLocaleString() }}: {{ last.created }} created, {{ last.updated }} updated, {{ last.unchanged }} unchanged<template v-if="last.edited">, {{ last.edited }} kept (edited in Publii)</template><template v-if="last.adopted"> · {{ last.adopted }} translations linked</template> · {{ last.redirects }} redirects</div>
                            <div
                                v-if="last.error"
                                class="plus-wp-warning">{{ last.error }}</div>
                            <details v-if="last.errors && last.errors.length">
                                <summary class="plus-wp-warning">{{ last.errors.length }} problem(s)</summary>
                                <ul class="plus-wp-errors">
                                    <li
                                        v-for="(e, i) in last.errors"
                                        :key="i">{{ e }}</li>
                                </ul>
                            </details>
                        </div>
                        <p class="plus-wp-muted">Next steps: check the posts, render the website, then use the AI assistant to polish texts and SEO, and AI alt texts for the photos.</p>
                    </template>

                    <template v-if="redirectsText">
                        <h3>Redirects</h3>
                        <textarea
                            class="plus-wp-redirects"
                            :value="redirectsText"
                            readonly
                            rows="8" />
                    </template>
                </template>
            </section>
        </div>
    </div>
</template>

<script>
export default {
    name: 'plus-wp-import',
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
            error: '',
            running: null,
            last: null,
            redirectsText: '',
            showAll: {},
            poll: null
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
        websites () {
            const sites = this.$store.state.sites || {};
            return Object.keys(sites).map(site => ({ site, name: (sites[site] && sites[site].displayName) || site }));
        },
        activeLangs () {
            return this.mapping ? Object.keys(this.mapping.languages).filter(l => this.mapping.languages[l].site) : [];
        },
        canRun () {
            return !!this.info && this.mapping.types.some(t => t.enabled) && (this.imageSource !== 'folder' || !!this.uploadsDir);
        }
    },
    async mounted () {
        await this.loadStatus();

        if (this.dumpFile) await this.scan(this.dumpFile);
    },
    beforeDestroy () {
        clearInterval(this.poll);
    },
    methods: {
        async loadStatus () {
            const status = await this.$plus.invoke('wp-import', 'status', this.site);

            this.dumpFile = status.config.dumpFile || '';
            this.running = status.running;
            this.last = status.last;
            this.redirectsText = await this.$plus.invoke('wp-import', 'redirects', this.site);
            return status;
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

                this.info = info;
                this.dumpFile = info.dumpFile;
                this.mapping = info.mapping;
                this.langPaths = { ...info.langPaths };
                this.imageSource = info.imageSource || 'download';
                this.uploadsDir = info.uploadsDir || '';
                this.writeRedirects = info.writeRedirects !== false;
            } catch (e) {
                this.error = e.message;
            } finally {
                this.busy = '';
            }
        },
        settings () {
            return JSON.parse(JSON.stringify({
                dumpFile: this.dumpFile,
                mapping: this.mapping,
                langPaths: this.langPaths,
                imageSource: this.imageSource,
                uploadsDir: this.uploadsDir,
                writeRedirects: this.writeRedirects
            }));
        },
        async save () {
            this.busy = 'save';

            try {
                await this.$plus.invoke('wp-import', 'save', this.site, this.settings());
                const info = await this.$plus.invoke('wp-import', 'scan', this.site, this.dumpFile);
                this.info = { ...this.info, preview: info.preview, sample: info.sample };
            } catch (e) {
                this.error = e.message;
            } finally {
                this.busy = '';
            }
        },
        async run () {
            this.busy = 'run';
            this.error = '';

            try {
                await this.$plus.invoke('wp-import', 'save', this.site, this.settings());

                this.poll = setInterval(() => this.loadStatus().catch(() => {}), 1500);

                const entry = await this.$plus.invoke('wp-import', 'run', this.site, {});

                this.last = entry;
                this.$bus.$emit('message-display', {
                    message: entry.error ? 'Import failed: ' + entry.error : `Imported: ${entry.created} created, ${entry.updated} updated.`,
                    type: entry.error || (entry.errors && entry.errors.length) ? 'warning' : 'success',
                    lifeTime: 5
                });
                await this.refreshPosts();
            } catch (e) {
                this.error = e.message;
            } finally {
                clearInterval(this.poll);
                this.busy = '';
                await this.loadStatus().catch(() => {});
            }
        },
        async refreshPosts () {
            try {
                const data = await this.$plus.invoke('wp-import', 'storeData', this.site);
                this.$store.commit('refreshAfterPostUpdate', data);
            } catch (e) {
                // lists refresh when the website is opened again
            }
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
.plus-wp {
    background: var(--bg-primary);
    display: flex;
    flex-direction: column;
    inset: var(--topbar-height) 0 0 0;
    position: fixed;
    z-index: var(--layer-overlay);
}

.plus-wp-header {
    align-items: center;
    border-bottom: 1px solid var(--color-border-subtle);
    display: flex;
    gap: var(--space-4);
    justify-content: space-between;
    padding: var(--space-3) var(--space-4);
}

.plus-wp-title {
    display: flex;
    flex-direction: column;
}

.plus-wp-actions {
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
}

.plus-wp-muted {
    color: var(--color-text-muted);
    font-size: var(--font-size-ui-sm);
}

.plus-wp-page {
    display: block;
    margin-bottom: var(--space-1);
}

.plus-wp-warning {
    color: var(--color-warning);
    font-size: var(--font-size-ui-sm);
}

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
    padding: var(--space-4);
}

.plus-wp-settings {
    border-right: 1px solid var(--color-border-subtle);
    flex: 0 0 480px;
}

.plus-wp-results {
    flex: 1;
    min-width: 0;
}

.plus-wp h3 {
    font-size: var(--font-size-ui-md);
    margin: var(--space-3) 0 var(--space-1);
}

.plus-wp-row {
    align-items: flex-end;
    display: flex;
    gap: var(--space-2);
}

.plus-wp-path {
    flex: 1;
    min-width: 0;
}

.plus-wp-field {
    display: flex;
    flex: 1;
    flex-direction: column;
    font-size: var(--font-size-ui-sm);
    gap: var(--space-1);
    min-width: 0;
}

.plus-wp-field input,
.plus-wp-field select {
    box-sizing: border-box;
    width: 100%;
}

.plus-wp-narrow {
    flex: 0 0 120px;
}

.plus-wp-lang,
.plus-wp-type {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding-bottom: var(--space-2);
}

.plus-wp-code {
    text-transform: uppercase;
}

.plus-wp-check {
    font-size: var(--font-size-ui-sm);
}

.plus-wp-indent {
    padding-left: var(--space-6);
}

.plus-wp-term {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
}

.plus-wp-term-name {
    flex: 1;
    font-size: var(--font-size-ui-sm);
}

.plus-wp-linkbutton {
    background: none;
    border: 0;
    color: var(--color-primary);
    cursor: pointer;
    font-size: var(--font-size-ui-sm);
    text-align: left;
}

.plus-wp-help {
    font-size: var(--font-size-ui-sm);
}

.plus-wp-help ul {
    padding-left: var(--space-4);
}

.plus-wp-table {
    border-collapse: collapse;
    font-size: var(--font-size-ui-sm);
}

.plus-wp-table th {
    font-weight: var(--font-weight-semibold);
    text-align: left;
}

.plus-wp-table th,
.plus-wp-table td {
    border-bottom: 1px solid var(--color-border-subtle);
    padding: var(--space-1) var(--space-3);
}

.plus-wp-sample,
.plus-wp-errors {
    font-size: var(--font-size-ui-sm);
    margin: 0;
    padding-left: var(--space-4);
}

.plus-wp-entry {
    font-size: var(--font-size-ui-sm);
}

.plus-wp-redirects {
    box-sizing: border-box;
    font-family: var(--font-family-mono, monospace);
    font-size: var(--font-size-ui-xs);
    width: 100%;
}
</style>
