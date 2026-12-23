import { useLayoutEffect } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FileViewerSourceContext, type FileViewerSource } from './file-viewer-source'
import { PdfFileViewer } from './pdf-file-viewer'

vi.mock('./pdf-canvas-view', () => ({
  PdfCanvasView: ({ bytes }: { bytes: ArrayBuffer }) => <div data-testid="pdf-canvas" data-bytes={bytes.byteLength} />,
}))

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('keeps a PDF ready when it loads before passive effects run', () => {
  function ImmediatelyLoadedPdf() {
    useLayoutEffect(() => {
      screen.getByTitle('PDF preview').dispatchEvent(new Event('load'))
    }, [])
    return <PdfFileViewer path="report.pdf" />
  }
  render(<ImmediatelyLoadedPdf />)
  expect(screen.queryByText('Loading PDF…')).not.toBeInTheDocument()
})

it('starts loading again when switching from a ready PDF to another path', () => {
  const view = render(<PdfFileViewer path="first.pdf" />)
  const first = screen.getByTitle('PDF preview')
  fireEvent.load(first)
  expect(screen.queryByText('Loading PDF…')).not.toBeInTheDocument()
  view.rerender(<PdfFileViewer path="second.pdf" />)
  const second = screen.getByTitle('PDF preview')
  expect(second).not.toBe(first)
  expect(second).toHaveAttribute('src', 'app://workspace/second.pdf')
  fireEvent.load(first)
  expect(screen.getByText('Loading PDF…')).toBeInTheDocument()
  fireEvent.load(second)
  expect(screen.queryByText('Loading PDF…')).not.toBeInTheDocument()
})

const webSource = (url: string) => ({ url: () => url, open: vi.fn() }) as unknown as FileViewerSource

// The web draws a PDF in the page with pdf.js, never the browser's viewer in a frame (2026-12-23).
it('draws a remote PDF in the page from the bytes it fetched on the cookie', async () => {
  const fetchMock = vi.fn(async () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  const blobUrl = 'https://org.example/v1/spaces/s1/blobs/abc'
  render(
    <FileViewerSourceContext.Provider value={webSource(blobUrl)}><PdfFileViewer path="report.pdf" /></FileViewerSourceContext.Provider>,
  )
  const view = await screen.findByTestId('pdf-canvas')
  expect(view.dataset.bytes).toBe('4')
  expect(fetchMock).toHaveBeenCalledWith(blobUrl, expect.anything())
  expect(screen.queryByTitle('PDF preview')).toBeNull()
})

it('offers to open a remote PDF it could not fetch', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 404 })))
  render(
    <FileViewerSourceContext.Provider value={webSource('https://org.example/v1/spaces/s1/blobs/abc')}><PdfFileViewer path="report.pdf" /></FileViewerSourceContext.Provider>,
  )
  expect(await screen.findByText('Cannot preview this PDF')).toBeInTheDocument()
})
