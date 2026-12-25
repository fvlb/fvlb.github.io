/* global bookWords */
importScripts('jszip.min.js', 'saxes.min.js', 'books.js?v=1.5');

const signal = new AbortController().signal;
self.onmessage = async ({ data: { bytes, type } }) => {
    const start = performance.now();
    const result = {};
    try {
        result.count = await bookWords(bytes, type, signal);
    } catch (error) {
        result.error = error.message;
    }
    self.postMessage({ ...result, duration: performance.now() - start });
};
