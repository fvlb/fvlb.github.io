/* global JSZip, bookWords, formats, extension, entryBytes, lang, tr */
const byId = (id) => document.getElementById(id);
document.documentElement.lang = lang;
if (lang === 'en') {
    for (const el of document.querySelectorAll('[data-en]')) el.textContent = el.dataset.en;
    byId('sort').setAttribute('aria-label', 'Sort');
    for (const button of document.querySelectorAll('#controls button'))
        button.setAttribute('aria-label', button.querySelector('span').textContent);
}
const zone = byId('drop-zone');
const speed = byId('speed');
const threads = byId('threads');
const progress = byId('progress');
const clear = byId('clearBtn');
const statusText = byId('status');
const tree = byId('tree');
const results = byId('results');
const errors = byId('errors');
let active;
let root;
let lastMode;

function reset() {
    active?.abort();
    active = root = null;
    threads.disabled = false;
    byId('nextRun').hidden = true;
    results.hidden = progress.hidden = clear.hidden = true;
    tree.replaceChildren();
    errors.querySelector('ul').replaceChildren();
    statusText.textContent = '';
}
clear.onclick = reset;

function choose(folder) {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.webkitdirectory = folder;
    input.onchange = () => {
        if (input.files.length) run(Array.from(input.files), []);
    };
    input.click();
}
byId('folderBtn').onclick = () => choose(true);
byId('filesBtn').onclick = () => choose(false);
zone.ondragover = (event) => {
    event.preventDefault();
    zone.classList.add('active');
};
zone.ondragleave = () => zone.classList.remove('active');
zone.ondrop = (event) => {
    event.preventDefault();
    zone.classList.remove('active');
    const items = Array.from(event.dataTransfer.items).filter((item) => item.kind === 'file');
    const entries = items
        .map((item) => item.getAsFileSystemHandle?.() ?? item.webkitGetAsEntry?.())
        .filter(Boolean);
    run(Array.from(event.dataTransfer.files), entries);
};

function folder(name) {
    return { name, children: [], folders: new Map(), words: 0, size: 0 };
}
function subfolder(parent, name) {
    if (!parent.folders.has(name)) {
        const child = folder(name);
        parent.folders.set(name, child);
        parent.children.push(child);
    }
    return parent.folders.get(name);
}

async function collect(entry, parent, signal) {
    signal.throwIfAborted();
    if (entry.kind === 'file' || entry.isFile) {
        parent.children.push({ name: entry.name, entry });
        return;
    }
    const dir = subfolder(parent, entry.name);
    if (entry.kind === 'directory') {
        for await (const child of entry.values()) await collect(child, dir, signal);
        return;
    }
    const reader = entry.createReader();
    while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) return;
        for (const child of batch) await collect(child, dir, signal);
    }
}

async function run(files, entries) {
    reset();
    active = new AbortController();
    const { signal } = active;
    const start = performance.now();
    const selection = folder(tr('Выбранные файлы', 'Selected files'));
    const tasks = [];
    const warnings = [];
    let unsupported = 0,
        folders = 0,
        books = 0,
        done = 0;
    progress.removeAttribute('value');
    progress.hidden = clear.hidden = false;
    clear.textContent = tr('Отменить', 'Cancel');
    statusText.textContent = tr('Чтение списка файлов…', 'Reading file list…');

    function enqueue(dir, path) {
        folders++;
        for (const child of dir.children) {
            if (child.children) enqueue(child, path + child.name + '/');
            else tasks.push({ node: child, path: path + child.name });
        }
    }
    const mode = threads.value;
    threads.disabled = true;
    const limit =
        mode === 'auto' ? Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)) : Number(mode);
    const times = { read: 0, unzip: 0, process: 0, overhead: 0 };
    const counts = {};
    async function timed(stage, action) {
        const before = performance.now();
        try {
            return await action();
        } finally {
            times[stage] += performance.now() - before;
        }
    }
    const workers = new Set();
    let parallel = location.protocol !== 'file:' && !!window.Worker;
    function stats(elapsed = performance.now() - start) {
        const seconds = Math.max(0.001, elapsed / 1000);
        const selected = mode === 'auto' ? ` (${tr('Авто', 'Auto')})` : '';
        return `${tr('Потоков', 'Threads')}: ${workers.size || 1}${selected} · ${(books / seconds).toFixed(1)} ${tr('книг/с', 'books/s')}`;
    }
    function finishFile() {
        progress.value = ++done;
        statusText.textContent = `${tr('Файлов', 'Files')}: ${done} / ${tasks.length} · ${stats()}`;
    }
    async function* jobs() {
        for (const { node, path } of tasks) {
            signal.throwIfAborted();
            try {
                const file =
                    node.file ||
                    (await timed('read', () =>
                        node.entry.getFile
                            ? node.entry.getFile()
                            : new Promise((resolve, reject) => node.entry.file(resolve, reject)),
                    ));
                signal.throwIfAborted();
                node.size = file.size;
                const type = extension(node.name);
                if (type === 'zip') {
                    const zip = await timed('read', () => JSZip.loadAsync(file));
                    const entries = Object.values(zip.files).filter(
                        (entry) => !entry.dir && formats.includes(extension(entry.name)),
                    );
                    let remaining = entries.length;
                    if (!remaining)
                        warnings.push(`${path}: ${tr('нет поддерживаемых книг', 'no supported books')}`);
                    for (const entry of entries) {
                        signal.throwIfAborted();
                        yield {
                            node,
                            name: `${path}/${entry.name}`,
                            read: () => timed('unzip', () => entryBytes(entry)),
                            finish() {
                                if (!--remaining) finishFile();
                                else statusText.textContent = `${tr('Книг', 'Books')}: ${books} · ${stats()}`;
                            },
                        };
                    }
                    if (entries.length) continue;
                } else if (formats.includes(type)) {
                    yield {
                        node,
                        name: path,
                        read: async () => new Uint8Array(await timed('read', () => file.arrayBuffer())),
                        finish: finishFile,
                    };
                    continue;
                } else unsupported++;
            } catch (error) {
                signal.throwIfAborted();
                warnings.push(`${path}: ${error.message}`);
            }
            finishFile();
        }
    }
    const queue = jobs();
    async function worker() {
        let thread;
        async function count(read, type) {
            const bytes = await read();
            signal.throwIfAborted();
            if (!parallel && !thread) return timed('process', () => bookWords(bytes, type, signal));
            let result, onAbort;
            const sent = performance.now();
            try {
                if (!thread) {
                    thread = new Worker(`worker.js?v=1.6&lang=${lang}`);
                    workers.add(thread);
                }
                result = await new Promise((resolve, reject) => {
                    onAbort = reject;
                    signal.addEventListener('abort', onAbort);
                    thread.onmessage = ({ data }) => resolve(data);
                    thread.onerror = thread.onmessageerror = reject;
                    thread.postMessage({ bytes, type }, [bytes.buffer]);
                });
            } catch {
                signal.throwIfAborted();
                parallel = false;
                thread?.terminate();
                workers.delete(thread);
                thread = null;
                const retry = await read();
                signal.throwIfAborted();
                return timed('process', () => bookWords(retry, type, signal));
            } finally {
                if (onAbort) signal.removeEventListener('abort', onAbort);
            }
            times.process += result.duration;
            times.overhead += Math.max(0, performance.now() - sent - result.duration);
            if (result.error) throw new Error(result.error);
            return result.count;
        }
        for await (const { node, name, read, finish } of queue) {
            signal.throwIfAborted();
            try {
                const type = extension(name);
                const words = await count(read, type);
                signal.throwIfAborted();
                counts[type] = (counts[type] || 0) + 1;
                node.words = (node.words ?? 0) + words;
                books++;
            } catch (error) {
                signal.throwIfAborted();
                warnings.push(`${name}: ${error.message}`);
            }
            finish();
        }
    }
    function stopWorkers() {
        for (const thread of workers) thread.terminate();
        workers.clear();
    }
    signal.addEventListener('abort', stopWorkers, { once: true });
    try {
        const handles = await Promise.all(entries);
        signal.throwIfAborted();
        for (const [i, file] of files.entries()) {
            if (handles[i]) continue;
            const parts = file.webkitRelativePath.split('/');
            parts.pop();
            parts.reduce(subfolder, selection).children.push({ name: file.name, file });
        }
        for (const entry of handles) if (entry) await collect(entry, selection, signal);
        signal.throwIfAborted();
        if (!selection.children.length) throw new Error(tr('Нет доступных файлов', 'No files available'));
        const top =
            selection.children.length === 1 && selection.children[0].children
                ? selection.children[0]
                : selection;
        enqueue(top, top === selection ? '' : top.name + '/');
        progress.max = tasks.length || 1;
        const listed = performance.now();
        if (limit === 1 || !parallel) await worker();
        else await Promise.all(Array.from({ length: limit }, worker));
        signal.throwIfAborted();
        summarize(top);
        root = top;
        lastMode = mode;
        const elapsed = performance.now() - start;
        const duration = (ms) => `${(ms / 1000).toFixed(2)} ${tr('с', 's')}`;
        byId('timings').textContent = [
            `${tr('Логических ядер', 'Logical cores')}: ${navigator.hardwareConcurrency || '?'} · ${tr('Воркеры / лимит', 'Workers / limit')}: ${workers.size}/${limit}`,
            Object.entries(counts)
                .sort()
                .map(([type, n]) => `${type.toUpperCase()}: ${n}`)
                .join(' · '),
            `${tr('Список файлов', 'File listing')}: ${duration(listed - start)}`,
            `${tr('Чтение и открытие ZIP', 'File reads & ZIP opening')}: ${duration(times.read)}`,
            `${tr('Извлечение книг из ZIP', 'ZIP book extraction')}: ${duration(times.unzip)}`,
            `${tr('Разбор книг и подсчёт', 'Book parsing & counting')}: ${duration(times.process)}`,
            `${tr('Запуск и обмен с потоками', 'Worker startup & messaging')}: ${duration(times.overhead)}`,
            `${tr('Слов/с', 'Words/s')}: ${Math.round((top.words * 1000) / Math.max(1, elapsed)).toLocaleString(lang)}`,
            !parallel && tr('Использован основной поток', 'Main thread fallback used'),
        ]
            .filter(Boolean)
            .join('\n');
        errors.hidden = !warnings.length;
        errors.open = false;
        errors.querySelector('summary').textContent =
            `${tr('Пропущено при обработке', 'Skipped')}: ${warnings.length}`;
        for (const message of warnings) {
            const li = document.createElement('li');
            li.textContent = message;
            errors.querySelector('ul').append(li);
        }
        statusText.textContent = [
            `${tr('Папок', 'Folders')}: ${folders - Number(top === selection)}`,
            `${tr('Файлов', 'Files')}: ${done}`,
            `${tr('Книг', 'Books')}: ${books}`,
            `${tr('Других файлов', 'Other files')}: ${unsupported}`,
            stats(elapsed),
            duration(elapsed),
        ].join(' · ');
        render();
        results.hidden = false;
    } catch (error) {
        if (!signal.aborted) statusText.textContent = `${tr('Ошибка', 'Error')}: ${error.message}`;
    } finally {
        signal.removeEventListener('abort', stopWorkers);
        stopWorkers();
        if (!signal.aborted) {
            threads.disabled = false;
            progress.hidden = true;
            clear.textContent = tr('Очистить', 'Clear');
        }
    }
}

function summarize(dir) {
    for (const child of dir.children) {
        if (child.children) summarize(child);
        dir.words += child.words || 0;
        dir.size += child.size || 0;
    }
}
function sizeLabel(size) {
    const units = tr(['Б', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ'], ['B', 'KiB', 'MiB', 'GiB', 'TiB']);
    let i = 0;
    while (size >= 1024 && i < units.length - 1) {
        size /= 1024;
        i++;
    }
    return `${Number(size.toFixed(2))}\u00a0${units[i]}`;
}
const plural = new Intl.PluralRules(lang);
const compactWords = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
function wordLabel(words) {
    const unit = tr({ one: 'слово', few: 'слова', many: 'слов' }, { one: 'word', other: 'words' })[
        plural.select(words)
    ];
    return `${words.toLocaleString(lang)} ${unit}`;
}
function label(node, info) {
    const parts = [];
    if (node.words != null) {
        const minutes = Math.ceil(node.words / (speed.validity.valid ? speed.valueAsNumber : 150));
        const hours = Math.floor(minutes / 60);
        const verbose = `${wordLabel(node.words)} · ${hours ? hours + tr(' ч ', ' h ') : ''}${minutes % 60} ${tr('мин', 'min')}`;
        if (info) {
            info.title = node.size == null ? verbose : `${verbose} · ${sizeLabel(node.size)}`;
            info.setAttribute('aria-label', info.title);
            parts.push(
                `¶ ${compactWords.format(node.words)}`,
                `${hours}:${String(minutes % 60).padStart(2, '0')}`,
            );
        } else parts.push(verbose);
    }
    if (node.size != null && (!info || node.words == null)) parts.push(sizeLabel(node.size));
    return parts.join(' · ');
}
const collator = new Intl.Collator(lang, { numeric: true });
function sortChildren(children) {
    const [key, order] = byId('sort').value.split(':');
    const direction = order === 'asc' ? 1 : -1;
    children.sort((a, b) => {
        if (!!a.children !== !!b.children) return a.children ? -1 : 1;
        if (key === 'name') return direction * collator.compare(a.name, b.name);
        if ((a[key] == null) !== (b[key] == null)) return a[key] == null ? 1 : -1;
        return direction * (a[key] - b[key]) || collator.compare(a.name, b.name);
    });
}
function row(node) {
    const dir = !!node.children;
    const item = document.createElement(dir ? 'details' : 'p');
    const heading = dir ? document.createElement('summary') : item;
    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.textContent = dir ? '📁 ' : extension(node.name) === 'zip' ? '📦 ' : '📄 ';
    heading.append(icon, node.name);
    const info = document.createElement(node.words == null ? 'small' : 'button');
    const compact = document.createElement('span');
    compact.textContent = label(node, info);
    info.append(compact);
    if (node.words != null) {
        if (node.size != null) {
            const size = document.createElement('span');
            size.className = 'size';
            size.textContent = sizeLabel(node.size);
            info.append(size);
        }
        info.type = 'button';
        info.setAttribute('aria-expanded', 'false');
        info.onclick = (event) => {
            event.preventDefault();
            info.setAttribute('aria-expanded', String(info.getAttribute('aria-expanded') !== 'true'));
        };
    }
    heading.append(info);
    if (dir) {
        item.append(heading);
        item.open = node.open ?? node === root;
        function populate() {
            if (item.childElementCount > 1) return;
            const children = document.createElement('div');
            sortChildren(node.children);
            let index = 0;
            function batch() {
                if (!item.isConnected) return;
                const end = Math.min(index + 200, node.children.length);
                while (index < end) children.append(row(node.children[index++]));
                if (index < node.children.length) requestAnimationFrame(batch);
            }
            item.append(children);
            requestAnimationFrame(batch);
        }
        if (item.open) populate();
        item.ontoggle = () => {
            if (!item.isConnected) return;
            node.open = item.open;
            if (item.open) populate();
        };
    }
    return item;
}
function render() {
    if (!root) return;
    tree.classList.toggle('by-size', byId('sort').value.startsWith('size:'));
    byId('stats').textContent = `${tr('Всего', 'Total')}: ${label(root)}`;
    tree.replaceChildren(row(root));
}
function setOpen(node, open) {
    node.open = open;
    for (const child of node.folders.values()) setOpen(child, open);
}
byId('expand').onclick = () => {
    setOpen(root, true);
    render();
};
byId('collapse').onclick = () => {
    setOpen(root, false);
    render();
};
byId('sort').onchange = render;
try {
    speed.value = localStorage.getItem('wordsCount.speed') || '150';
    const saved =
        localStorage.getItem('wordsCount.threads') ??
        (localStorage.getItem('wordsCount.single') === 'true' ? '1' : 'auto');
    if (Array.from(threads.options).some((option) => option.value === saved)) threads.value = saved;
} catch {
    /* Storage can be disabled. */
}
threads.onchange = () => {
    byId('nextRun').hidden = !root || threads.value === lastMode;
    try {
        localStorage.setItem('wordsCount.threads', threads.value);
    } catch {
        /* Session only. */
    }
};
speed.onchange = () => {
    if (!speed.reportValidity()) return;
    try {
        localStorage.setItem('wordsCount.speed', speed.value);
    } catch {
        /* Session only. */
    }
    render();
};
