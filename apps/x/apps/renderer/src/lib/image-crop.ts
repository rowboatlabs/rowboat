import type { Area } from 'react-easy-crop'

// Square crops for profile photos and org logos (2026-12-07): the canvas half
// of components/spaces/image-crop-dialog.tsx.

export type CroppedImage = { bytes: string; mime: 'image/png' | 'image/jpeg'; preview: string }

/** The output's side in pixels: sharp at the largest size we draw, and small enough for Harbor's 1 MB limit. */
const SIDE = 512
const MAX_BYTES = 1024 * 1024

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve(img)
        img.onerror = () => reject(new Error('Could not read this image. Please try another file.'))
        img.src = src
    })
}

function toBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob | null> {
    return new Promise((resolve) => canvas.toBlob(resolve, mime, quality))
}

/** Draws the chosen square at SIDE×SIDE: PNG keeps a logo's transparency; JPEG when a photo's PNG is over the limit. */
export async function cropToSquare(src: string, area: Area): Promise<CroppedImage> {
    const img = await loadImage(src)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = SIDE
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not crop this image.')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, SIDE, SIDE)
    let blob = await toBlob(canvas, 'image/png')
    let mime: CroppedImage['mime'] = 'image/png'
    if (!blob || blob.size > MAX_BYTES) {
        blob = await toBlob(canvas, 'image/jpeg', 0.9)
        mime = 'image/jpeg'
    }
    if (!blob) throw new Error('Could not crop this image.')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    const encoded = btoa(binary)
    return { bytes: encoded, mime, preview: `data:${mime};base64,${encoded}` }
}
