/** pdf.js with its worker, loaded on first use: one of the page's own scripts, so no policy blocks it (2026-12-23). */
export async function loadPdfJs() {
    const [pdfjs, worker] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    return pdfjs
}
