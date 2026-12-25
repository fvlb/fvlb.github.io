/* global bookWords */
importScripts('jszip.min.js', 'saxes.min.js', 'books.js?v=1.5');

const signal = new AbortController().signal;
self.onmessage = async ({ data: { bytes, type } }) => {
    try {
        self.postMessage({ count: await bookWords(bytes, type, signal) });
    } catch (error) {
        self.postMessage({ error: error.message });
    }
};
