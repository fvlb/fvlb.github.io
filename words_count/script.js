/* global JSZip, bookWords, formats, extension */
const byId = (id) => document.getElementById(id);
const zone = byId('drop-zone');
const speed = byId('speed');
const progress = byId('progress');
const clear = byId('clearBtn');
const statusText = byId('status');
const tree = byId('tree');
const results = byId('results');
const errors = byId('errors');
let active;
let root;

function reset() {
    active?.abort();
    active = root = null;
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
    const selection = folder('Выбранные файлы');
    const tasks = [];
    const warnings = [];
    let unsupported = 0,
        folders = 0,
        books = 0,
        done = 0;
    progress.removeAttribute('value');
    progress.hidden = clear.hidden = false;
    clear.textContent = 'Отменить';
    statusText.textContent = 'Чтение списка файлов…';

    function enqueue(dir, path) {
        folders++;
        for (const child of dir.children) {
            if (child.children) enqueue(child, path + child.name + '/');
            else tasks.push({ node: child, path: path + child.name });
        }
    }
    async function processFile({ node, path }) {
        const type = extension(node.name);
        async function addBook(name, read) {
            try {
                const bytes = await read();
                signal.throwIfAborted();
                const count = await bookWords(bytes, extension(name), signal);
                node.words = (node.words ?? 0) + count;
                books++;
            } catch (error) {
                signal.throwIfAborted();
                warnings.push(`${name}: ${error.message}`);
            }
        }
        try {
            const file =
                node.file ||
                (await (node.entry.getFile
                    ? node.entry.getFile()
                    : new Promise((resolve, reject) => node.entry.file(resolve, reject))));
            signal.throwIfAborted();
            node.size = file.size;
            if (type === 'zip') {
                const zip = await JSZip.loadAsync(file);
                let found = false;
                for (const entry of Object.values(zip.files)) {
                    signal.throwIfAborted();
                    if (entry.dir || !formats.includes(extension(entry.name))) continue;
                    found = true;
                    await addBook(`${path}/${entry.name}`, () => entry.async('uint8array'));
                }
                if (!found) warnings.push(`${path}: нет поддерживаемых книг`);
            } else if (formats.includes(type)) {
                await addBook(path, async () => new Uint8Array(await file.arrayBuffer()));
            } else unsupported++;
        } catch (error) {
            signal.throwIfAborted();
            warnings.push(`${path}: ${error.message}`);
        }
    }
    const queue = tasks.values();
    async function worker() {
        for (const task of queue) {
            signal.throwIfAborted();
            await processFile(task);
            signal.throwIfAborted();
            progress.value = ++done;
            statusText.textContent = `Файлов: ${done} / ${tasks.length}`;
        }
    }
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
        if (!selection.children.length) throw new Error('Нет доступных файлов');
        const top =
            selection.children.length === 1 && selection.children[0].children
                ? selection.children[0]
                : selection;
        enqueue(top, top === selection ? '' : top.name + '/');
        progress.max = tasks.length || 1;
        await Promise.all(Array.from({ length: 3 }, worker));
        signal.throwIfAborted();
        summarize(top);
        root = top;
        errors.hidden = !warnings.length;
        errors.open = false;
        errors.querySelector('summary').textContent = `Пропущено при обработке: ${warnings.length}`;
        for (const message of warnings) {
            const li = document.createElement('li');
            li.textContent = message;
            errors.querySelector('ul').append(li);
        }
        statusText.textContent = `Папок: ${folders - Number(top === selection)} · Файлов: ${done} · Книг: ${books} · Других файлов: ${unsupported} · ${((performance.now() - start) / 1000).toFixed(2)} с`;
        render();
        results.hidden = false;
    } catch (error) {
        if (!signal.aborted) statusText.textContent = `Ошибка: ${error.message}`;
    } finally {
        if (!signal.aborted) {
            progress.hidden = true;
            clear.textContent = 'Очистить';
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
    const units = ['Б', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ'];
    let i = 0;
    while (size >= 1024 && i < units.length - 1) {
        size /= 1024;
        i++;
    }
    return `${Number(size.toFixed(2))} ${units[i]}`;
}
const plural = new Intl.PluralRules('ru');
const compactWords = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
function wordLabel(words) {
    const unit = { one: 'слово', few: 'слова', many: 'слов' }[plural.select(words)];
    return `${words.toLocaleString('ru-RU')} ${unit}`;
}
function label(node, compact = false) {
    const parts = [];
    if (node.words != null) {
        const minutes = Math.ceil(node.words / (speed.validity.valid ? speed.valueAsNumber : 150));
        const hours = Math.floor(minutes / 60);
        parts.push(
            compact ? `${compactWords.format(node.words)} слов` : wordLabel(node.words),
            `${hours ? hours + ' ч ' : ''}${minutes % 60} мин`,
        );
    }
    if (node.size != null) parts.push(sizeLabel(node.size));
    return parts.join(' · ');
}
const collator = new Intl.Collator('ru', { numeric: true });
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
    heading.textContent = (dir ? '📁 ' : extension(node.name) === 'zip' ? '📦 ' : '📄 ') + node.name;
    const info = document.createElement('small');
    const compact = node.words >= 1000;
    info.textContent = ' ' + label(node, compact);
    if (compact) info.title = wordLabel(node.words);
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
    byId('stats').textContent = `Всего: ${label(root)}`;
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
} catch {
    /* Storage can be disabled. */
}
speed.onchange = () => {
    if (!speed.reportValidity()) return;
    try {
        localStorage.setItem('wordsCount.speed', speed.value);
    } catch {
        /* Session only. */
    }
    render();
};
