/* exported formats, extension, bookWords */
/* global JSZip */
const formats = ['txt', 'fb2', 'rtf', 'docx', 'epub'];

function extension(name) {
    return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
}

function countWords(text) {
    const word = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[-‐‑'’][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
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
    if (!header.startsWith('{\\rtf')) throw new Error('Некорректный RTF');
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
            if (!state) throw new Error('Некорректный RTF');
        } else if (control === 'bin') {
            throw new Error('RTF с бинарной вставкой не поддерживается');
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
    if (stack.length) throw new Error('Незавершённый RTF');
    return text.join('');
}

function xml(source) {
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Некорректный XML');
    return doc;
}

function tags(doc, name) {
    return Array.from(doc.getElementsByTagNameNS('*', name));
}

function bodyWords(doc) {
    const bodies = tags(doc, 'body');
    if (!bodies.length) throw new Error('Не найден текст книги');
    for (const name of ['script', 'style', 'binary']) for (const el of tags(doc, name)) el.remove();
    for (const name of [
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
    ]) {
        for (const el of tags(doc, name)) el.append(' ');
    }
    return bodies.reduce((sum, body) => sum + countWords(body.textContent), 0);
}

async function readXml(zip, path) {
    const entry = zip.file(path);
    if (!entry) throw new Error(`Нет ${path}`);
    return xml(decode(await entry.async('uint8array')).replaceAll('&nbsp;', ' '));
}

async function epubWords(zip, signal) {
    const container = await readXml(zip, 'META-INF/container.xml');
    const path = tags(container, 'rootfile')[0]?.getAttribute('full-path');
    if (!path) throw new Error('Не найден манифест EPUB');
    const pkg = await readXml(zip, path);
    const items = new Map(tags(pkg, 'item').map((item) => [item.id, item]));
    const chapters = tags(pkg, 'itemref');
    if (!chapters.length) throw new Error('В EPUB нет глав');
    let words = 0;
    for (const chapter of chapters) {
        signal.throwIfAborted();
        const item = items.get(chapter.getAttribute('idref'));
        const href = item?.getAttribute('href');
        if (!href) throw new Error('Не найдена глава EPUB');
        if (item.getAttribute('media-type') === 'image/svg+xml') continue;
        const url = new URL(href, new URL(path, 'https://book.invalid/'));
        words += bodyWords(await readXml(zip, decodeURIComponent(url.pathname.slice(1))));
    }
    return words;
}

async function bookWords(bytes, type, signal) {
    if (type === 'txt') return countWords(decode(bytes));
    if (type === 'rtf') return countWords(rtfText(bytes));
    if (type === 'fb2') return bodyWords(xml(decode(bytes)));
    const zip = await JSZip.loadAsync(bytes);
    if (type === 'epub') return epubWords(zip, signal);
    const doc = await readXml(zip, 'word/document.xml');
    const body = tags(doc, 'body')[0];
    if (!body) throw new Error('Не найден текст DOCX');
    const text = [];
    for (const node of body.getElementsByTagNameNS('*', '*')) {
        if (node.localName === 't') text.push(node.textContent);
        else if (['p', 'tab', 'br', 'cr'].includes(node.localName)) text.push(' ');
    }
    return countWords(text.join(''));
}
