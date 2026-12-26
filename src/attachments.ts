import { maxText, maxUpload, type Attachment } from '../chat'
export async function readAttachment(file: File): Promise<Attachment> {
  const name = file.name
  if (file.size > maxUpload) throw Error('Select files under 12 MiB.')
  if (/^image\/(png|jpeg|webp)$/i.test(file.type)) {
    if (file.size > 8 * 1024 * 1024) throw Error('Select an image under 8 MiB.')
    const image = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(Error('Cannot open image.'))
      reader.readAsDataURL(file)
    })
    return { name, image }
  }
  let text = ''
  if (/\.pdf$/i.test(name)) {
    const pdf = await import('pdfjs-dist')
    pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
    const task = pdf.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
    })
    try {
      const doc = await task.promise
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i)
        const lines = (await page.getTextContent()).items
          .map((x) => ('str' in x ? x.str + (x.hasEOL ? '\n' : ' ') : ''))
          .join('')
        if (lines.trim()) text += '[Page ' + i + ']\n' + lines + '\n'
        page.cleanup()
        if (text.length > maxText) break
      }
    } finally {
      await task.destroy()
    }
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    } catch {
      throw Error('Choose a UTF-8 text or code file, PDF, PNG, JPEG or WebP.')
    }
  }
  if (!text.trim() || text.includes('\0'))
    throw Error('No readable text. For scans, attach the page as an image.')
  if (text.length > maxText) throw Error('Use a smaller excerpt, up to 300,000 characters per file.')
  return { name, text }
}
