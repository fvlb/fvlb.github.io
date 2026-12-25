/* global processFile */
importScripts('jszip.min.js', 'saxes.min.js', 'books.js?v=1.7');

const signal = new AbortController().signal;
self.onmessage = async ({ data: { bytes, type } }) => {
    const start = performance.now();
    const result = await processFile(bytes, type, signal, (book) => self.postMessage(book));
    self.postMessage({ ...result, duration: performance.now() - start });
};
