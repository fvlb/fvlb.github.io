/* exported formats, extension, bookWords, entryBytes, openArchive, processFile, timed, lang, tr */
/* global JSZip, saxes */
const formats = ['txt', 'fb2', 'rtf', 'docx', 'epub'];
const preferred = new URLSearchParams(location.search).get('lang') || navigator.language;
const lang = preferred.split('-')[0] === 'ru' ? 'ru' : 'en';
const tr = (ru, en) => (lang === 'ru' ? ru : en);

function extension(name) {
    return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
}

function countWords(text) {
    // Use simple ranges only when every character has a known Unicode word classification.
    const word = /[^\x00-\xA0«»\u0400-\u0481\u048A-\u04FF\u2000-\u206F№]/.test(text)
        ? /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[-‐‑'’][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu
        : /[a-zA-Z0-9\u0400-\u04FF]+(?:[-‐‑'’][a-zA-Z0-9\u0400-\u04FF]+)*/g;
    let count = 0;
    while (word.test(text)) count++;
    return count;
}

function decode(bytes) {
    if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes);
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return new TextDecoder('windows-1251').decode(bytes);
    }
}

function rtfText(bytes) {
    const header = new TextDecoder().decode(bytes.subarray(0, 512));
    if (!header.startsWith('{\\rtf')) throw new Error(tr('Некорректный RTF', 'Invalid RTF'));
    const page = header.match(/\\ansicpg(\d+)/)?.[1] || '1252';
    const decoder = new TextDecoder(page === '65001' ? 'utf-8' : 'windows-' + page);
    const raw = decoder.decode(bytes);
    const text = [];
    const stack = [];
    let state = { hidden: false, uc: 1 };
    let skip = 0;
    const tokens = /[{}]|\\([a-z]+)(-?\d+)? ?|\\'([\da-f]{2})|\\(.)|[^{}\\\r\n]+/gi;
    for (const [token, control, number, hex, symbol] of raw.matchAll(tokens)) {
        if (token === '{') {
            stack.push(state);
            state = { ...state };
        } else if (token === '}') {
            state = stack.pop();
            if (!state) throw new Error(tr('Некорректный RTF', 'Invalid RTF'));
        } else if (control === 'bin') {
            throw new Error(
                tr('RTF с бинарной вставкой не поддерживается', 'RTF with binary data is unsupported'),
            );
        } else if (
            symbol === '*' ||
            [
                'fonttbl',
                'colortbl',
                'stylesheet',
                'info',
                'pict',
                'object',
                'header',
                'footer',
                'fldinst',
                'listtable',
                'listoverridetable',
            ].includes(control)
        ) {
            state.hidden = true;
        } else if (!state.hidden) {
            if (control === 'uc') state.uc = Number(number);
            else if (control === 'u') {
                text.push(String.fromCharCode(Number(number)));
                skip = state.uc;
            } else if (['par', 'line', 'tab', 'cell', 'row', 'emdash', 'endash'].includes(control))
                text.push(' ');
            else if (!control) {
                const value = hex ? decoder.decode(Uint8Array.of(parseInt(hex, 16))) : symbol ? ' ' : token;
                text.push(value.slice(skip));
                skip = Math.max(0, skip - value.length);
            }
        }
    }
    if (stack.length) throw new Error(tr('Незавершённый RTF', 'Incomplete RTF'));
    return text.join('');
}

function parseXml(source, open, close, text) {
    const parser = new saxes.SaxesParser({ xmlns: true });
    parser.on('opentag', open);
    if (close) parser.on('closetag', close);
    if (text) {
        parser.on('text', text);
        parser.on('cdata', text);
    }
    parser.on('error', () => {
        throw new Error(tr('Некорректный XML', 'Invalid XML'));
    });
    parser.write(source).close();
}

const blocks = new Set([
    'p',
    'div',
    'section',
    'title',
    'li',
    'br',
    'td',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'v',
    'subtitle',
    'blockquote',
]);

function bodyWords(source, docx = false) {
    const text = [];
    let found = false;
    let inBody = false;
    let hidden = 0;
    let inText = false;
    parseXml(
        source,
        ({ local }) => {
            if (local === 'body') found = inBody = true;
            if (!inBody) return;
            if (docx) {
                if (local === 't') inText = true;
                else if (['p', 'tab', 'br', 'cr'].includes(local)) text.push(' ');
            } else if (hidden || ['script', 'style', 'binary'].includes(local)) hidden++;
        },
        ({ local }) => {
            if (!inBody) return;
            if (hidden) hidden--;
            else if (local === 'body') {
                inBody = false;
                text.push(' ');
            } else if (docx) {
                if (local === 't') inText = false;
            } else if (blocks.has(local)) text.push(' ');
        },
        (value) => {
            if (inBody && !hidden && (!docx || inText)) text.push(value);
        },
    );
    if (!found)
        throw new Error(
            docx
                ? tr('Не найден текст DOCX', 'DOCX text not found')
                : tr('Не найден текст книги', 'Book text not found'),
        );
    return countWords(text.join(''));
}

async function openArchive(bytes) {
    const zip = await JSZip.loadAsync(bytes);
    const entries = Object.values(zip.files).filter(
        (entry) => !entry.dir && formats.includes(extension(entry.name)),
    );
    if (!entries.length) throw new Error(tr('нет поддерживаемых книг', 'no supported books'));
    return entries;
}

async function timed(times, stage, action) {
    const before = performance.now();
    try {
        return await action();
    } finally {
        times[stage] += performance.now() - before;
    }
}

async function processFile(bytes, type, signal, report) {
    const result = { open: 0, unzip: 0, process: 0 };
    try {
        if (type === 'zip') {
            const entries = await timed(result, 'open', () => openArchive(bytes));
            for (const entry of entries) {
                signal.throwIfAborted();
                const name = entry.name;
                try {
                    const data = await timed(result, 'unzip', () => entryBytes(entry));
                    signal.throwIfAborted();
                    const count = await timed(result, 'process', () =>
                        bookWords(data, extension(name), signal),
                    );
                    report({ name, count, size: data.length });
                } catch (error) {
                    signal.throwIfAborted();
                    report({ name, error: error.message });
                }
            }
        } else {
            result.count = await timed(result, 'process', () => bookWords(bytes, type, signal));
        }
    } catch (error) {
        result.error = error.message;
    }
    return result;
}

async function entryBytes(entry) {
    // JSZip 3.10 exposes compressed bytes only via _data. Keep its public reader as a fallback.
    const data = entry._data;
    if (data?.compression?.magic === '\x08\x00' && data.compressedContent instanceof Uint8Array) {
        let inflate;
        try {
            inflate = new DecompressionStream('deflate-raw');
        } catch {
            return entry.async('uint8array');
        }
        const stream = new Blob([data.compressedContent]).stream().pipeThrough(inflate);
        const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
        if (bytes.length !== data.uncompressedSize)
            throw new Error(tr('Неверный размер файла в ZIP', 'Incorrect file size in ZIP'));
        return bytes;
    }
    return entry.async('uint8array');
}

async function readXml(zip, path) {
    const entry = zip.file(path);
    if (!entry) throw new Error(`${tr('Нет', 'Missing')} ${path}`);
    return decode(await entryBytes(entry)).replaceAll('&nbsp;', ' ');
}

async function epubWords(zip, signal) {
    let path;
    parseXml(await readXml(zip, 'META-INF/container.xml'), ({ local, attributes }) => {
        if (local === 'rootfile') path ??= attributes['full-path']?.value;
    });
    if (!path) throw new Error(tr('Не найден манифест EPUB', 'EPUB manifest not found'));
    const items = new Map();
    const chapters = [];
    parseXml(await readXml(zip, path), ({ local, attributes }) => {
        if (local === 'item') items.set(attributes.id?.value, attributes);
        if (local === 'itemref') chapters.push(attributes.idref?.value);
    });
    if (!chapters.length) throw new Error(tr('В EPUB нет глав', 'No chapters in EPUB'));
    let words = 0;
    for (const chapter of chapters) {
        signal.throwIfAborted();
        const item = items.get(chapter);
        const href = item?.href?.value;
        if (!href) throw new Error(tr('Не найдена глава EPUB', 'EPUB chapter not found'));
        if (item['media-type']?.value === 'image/svg+xml') continue;
        const url = new URL(href, new URL(path, 'https://book.invalid/'));
        words += bodyWords(await readXml(zip, decodeURIComponent(url.pathname.slice(1))));
    }
    return words;
}

async function bookWords(bytes, type, signal) {
    if (type === 'txt') return countWords(decode(bytes));
    if (type === 'rtf') return countWords(rtfText(bytes));
    if (type === 'fb2') return bodyWords(decode(bytes));
    const zip = await JSZip.loadAsync(bytes);
    if (type === 'epub') return epubWords(zip, signal);
    return bodyWords(await readXml(zip, 'word/document.xml'), true);
}
