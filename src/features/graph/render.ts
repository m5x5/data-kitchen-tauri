/** Markdown and Mermaid to sanitised elements. The libraries load when first needed. */
import { sanitizeHtml, sanitizeSvg } from './safe'

let seq = 0
/** Mermaid 13 draws without a DOM and never reads the settings below from the text of a diagram. */
export async function mermaidSource(text: string, dark: boolean): Promise<string> {
  const { default: mermaid } = await import('mermaid')
  const { svg } = await mermaid.render(`dk-mermaid-${++seq}`, text, {
    config: { securityLevel: 'strict', theme: dark ? 'classic-dark' : 'classic', maxTextSize: 50_000, maxEdges: 500, output: { cssVariables: false } },
  })
  return svg
}
export async function mermaidSvg(text: string, dark: boolean): Promise<SVGElement> {
  const el = sanitizeSvg(await mermaidSource(text, dark))
  if (!el) throw new Error('The diagram is empty.')
  el.style.height = 'auto'
  return el
}

export async function markdownBody(text: string, base: string, dark: boolean): Promise<HTMLElement> {
  const { Marked } = await import('marked')
  const html = await new Marked({ gfm: true, breaks: false }).parse(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ''))
  const body = sanitizeHtml(html, base)
  for (const code of [...body.querySelectorAll('pre > code.language-mermaid')]) {
    try { code.parentElement!.replaceWith(await mermaidSvg(code.textContent ?? '', dark)) } catch { /* stays as source text */ }
  }
  return body
}

export const PREVIEW_CSS = `
:host { display: block; contain: content; color: inherit; font: 14px/1.6 -apple-system, system-ui, sans-serif; }
.md { max-width: 780px; margin: 0 auto; padding: 20px 28px 48px; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
.md > :first-child { margin-top: 0; }
h1 { font-size: 26px; line-height: 1.25; letter-spacing: -0.01em; margin: 1.2em 0 .5em; } h2 { font-size: 20px; margin: 1.4em 0 .5em; } h3 { font-size: 16px; margin: 1.3em 0 .4em; }
p, ul, ol, pre, table, blockquote { margin: 0 0 1em; } ul, ol { padding-left: 1.6em; }
a { color: var(--dk-accent); } img { max-width: 100%; height: auto; border-radius: 6px; }
code { font: 12.5px ui-monospace, Menlo, monospace; background: var(--dk-chrome); padding: 1px 5px; border-radius: 4px; }
pre { background: var(--dk-chrome); border: 1px solid var(--dk-border); border-radius: 8px; padding: 10px 12px; overflow: auto; } pre code { background: none; padding: 0; }
blockquote { border-left: 3px solid var(--dk-border); padding-left: 14px; color: var(--dk-muted); margin-left: 0; }
table { border-collapse: collapse; display: block; overflow: auto; } th, td { border: 1px solid var(--dk-border); padding: 5px 10px; text-align: left; }
hr { border: 0; border-top: 1px solid var(--dk-border); margin: 1.6em 0; }
.diagram { padding: 20px; text-align: center; }`
